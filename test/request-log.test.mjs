import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { observeRequest } from '../src/request-log.mjs'
import { createWhisperServer } from '../src/server.mjs'
import { createCore } from '../src/core.mjs'
import { ADMIN, request } from './helpers.mjs'

test('Journal HTTP — aucune écoute par défaut et collecteurs défaillants isolés', async () => {
  const res = new EventEmitter()
  const req = { method: 'GET', url: '/health' }
  observeRequest(req, res, randomUUID())
  assert.deepEqual(res.eventNames(), [])
  let calls = 0
  for (const sink of [
    () => { calls++; throw new Error('indisponible') },
    async () => { calls++; throw new Error('indisponible') }
  ]) {
    observeRequest(req, res, randomUUID(), sink)
    res.emit('finish')
    res.emit('close')
    assert.deepEqual(res.eventNames(), [])
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2)
})

test('Journal HTTP — fermeture avant ou après en-têtes, sans double entrée', () => {
  for (const headersSent of [false, true]) {
    const res = Object.assign(new EventEmitter(), { headersSent, statusCode: 200 })
    const events = []
    observeRequest({ method: 'GET', url: '/v1/stream?ticket=prive' }, res, randomUUID(), e => events.push(e))
    res.emit('close')
    res.emit('finish')
    assert.equal(events.length, 1)
    assert.equal(events[0].aborted, true)
    assert.equal(events[0].status, headersSent ? 200 : null)
    assert.equal(events[0].route, '/v1/stream')
    assert.deepEqual(res.eventNames(), [])
  }
})

test('Journal HTTP — les arguments, chemins arbitraires et méthodes inconnues restent privés', () => {
  for (const [url, expected] of [
    ['/v1/admin/keys/prive/rotate', '/v1/admin/keys/{id}/rotate'],
    ['/v1/admin/keys/prive/revoke', '/v1/admin/keys/{id}/revoke'],
    ['/v1/admin/keys/prive/plan', '/v1/admin/keys/{id}/plan'],
    ['/v1/notifications/prive%2Fabc', '/v1/notifications/{id}'],
    ['/v1/webhooks/prive', '/v1/webhooks/{id}'],
    ['/v1/notifications/read-all', '/v1/notifications/read-all'],
    ['/v1/pilot/pair?code=prive', '/v1/pilot/pair'],
    ['/v1/ingest/prive', '/v1/ingest/{adapter}'],
    ['/v1/admin/keys/prive/secret', 'unknown'],
    ['http://[prive', 'unknown']
  ]) {
    const res = new EventEmitter()
    let entry
    observeRequest({ method: 'PRIVE', url }, res, randomUUID(), e => { entry = e })
    res.emit('finish')
    assert.equal(entry.method, 'OTHER')
    assert.equal(entry.route, expected)
  }
})

test('Journal HTTP — corrélation côté serveur et champs strictement limités sur succès et erreurs', async t => {
  const events = []
  const core = createCore({ dbPath: ':memory:', adminKey: ADMIN })
  const app = createWhisperServer(core, { requestLog: entry => events.push(entry) })
  t.after(async () => { await app.close(); core.close() })
  const { port } = await app.listen(0, '127.0.0.1')
  const base = 'http://127.0.0.1:' + port
  const supplied = randomUUID()
  const headers = { 'x-request-id': supplied, 'x-forwarded-for': '192.0.2.44', 'idempotency-key': 'prive' }
  for (const [path, init, route, status] of [
    ['/v1/admin/keys?client=prive', { method: 'POST', body: { name: 'prive', plan: 'free' }, token: ADMIN }, '/v1/admin/keys', 201],
    ['/v1/notifications/prive', { token: 'prive' }, '/v1/notifications/{id}', 401],
    ['/v1/stream?ticket=prive', {}, '/v1/stream', 401],
    ['/inconnu/prive', {}, 'unknown', 404]
  ]) {
    const result = await request(base, path, { ...init, headers })
    assert.equal(result.status, status)
    const id = result.headers.get('x-request-id')
    assert.ok(id && id !== supplied)
    const entry = events.at(-1)
    assert.deepEqual(entry, {
      event: 'http_request', at: new Date(entry.at).toISOString(), request_id: id,
      method: init.method ?? 'GET', route, status, duration_ms: entry.duration_ms, aborted: false
    })
    assert.ok(Number.isFinite(entry.duration_ms) && entry.duration_ms >= 0)
    if (status === 201) {
      assert.equal(core.store.get('SELECT request_id FROM admin_audit').request_id, id)
      assert.ok(!JSON.stringify(entry).includes(result.json.token))
    }
  }
  assert.equal(events.length, 4)
  assert.equal(new Set(events.map(e => e.request_id)).size, 4)
  assert.doesNotMatch(JSON.stringify(events), /prive|127\.0\.0\.1|192\.0\.2\.44|wadm_/)
})

test('Journal HTTP — une seule entrée à la fermeture d’un vrai flux SSE', { timeout: 5000 }, async t => {
  const core = createCore({ dbPath: ':memory:', adminKey: ADMIN })
  const events = []
  const closed = Promise.withResolvers()
  const app = createWhisperServer(core, { requestLog(entry) {
    events.push(entry)
    if (entry.route === '/v1/stream') closed.resolve(entry)
  } })
  t.after(async () => { await app.close(); core.close() })
  const { port } = await app.listen(0, '127.0.0.1')
  const base = 'http://127.0.0.1:' + port
  const { json: { ticket } } = await request(base, '/v1/stream/ticket', { method: 'POST', token: ADMIN })
  const response = await fetch(base + '/v1/stream?ticket=' + encodeURIComponent(ticket))
  assert.equal(response.status, 200)
  assert.equal(events.length, 1)
  await response.body.cancel()
  const entry = await closed.promise
  assert.equal(events.length, 2)
  assert.equal(entry.aborted, true)
  assert.equal(entry.status, 200)
  assert.equal(entry.request_id, response.headers.get('x-request-id'))
  assert.ok(!JSON.stringify(events).includes(ticket))
})

test('Journal HTTP — la CLI active la sortie JSON uniquement sur demande', { timeout: 10000 }, async t => {
  for (const enabled of [false, true]) {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const child = spawn(process.execPath, ['src/cli.mjs'], {
      cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
      env: { WHISPER_DB: ':memory:', WHISPER_DATA_DIR: root, WHISPER_ADMIN_KEY: ADMIN,
        WHISPER_HOST: '127.0.0.1', WHISPER_PORT: '0', ...(enabled && { WHISPER_REQUEST_LOG: '1' }) }
    })
    t.after(() => { if (child.exitCode === null && !child.killed) child.kill() })
    const exited = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const ready = JSON.parse((await lines.next()).value)
    const response = await request(ready.url, '/health?ticket=prive')
    assert.equal(response.status, 200)
    // Sous Windows, SIGTERM termine immédiatement le processus. Laisser le lecteur
    // recevoir le reçu effectif, ou observer le silence lorsque l'option est désactivée.
    const rows = []
    const first = Promise.withResolvers()
    const drain = (async () => {
      for await (const line of lines) {
        rows.push(JSON.parse(line))
        first.resolve()
      }
    })()
    let timer
    try {
      await Promise.race([first.promise, new Promise(resolve => {
        timer = setTimeout(resolve, enabled ? 3000 : 200)
      })])
    } finally { clearTimeout(timer); child.kill('SIGTERM') }
    await Promise.all([exited, drain])
    assert.equal(rows.length, enabled ? 1 : 0)
    if (enabled) {
      assert.equal(rows[0].event, 'http_request')
      assert.equal(rows[0].request_id, response.headers.get('x-request-id'))
      assert.equal(rows[0].route, '/health')
      assert.doesNotMatch(JSON.stringify(rows), /prive|127\.0\.0\.1|wadm_/)
    }
  }
})
