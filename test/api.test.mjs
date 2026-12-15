import test from 'node:test'
import assert from 'node:assert/strict'
import pkg from '../package.json' with { type: 'json' }
import { validateRegistry } from '../src/modules.mjs'
import { startServer, request, createKey, ADMIN } from './helpers.mjs'

test('API — santé, plans, OpenAPI, docs et en-têtes de sécurité', async t => {
  const s = await startServer()
  t.after(() => s.close())

  const health = await request(s.base, '/health')
  assert.equal(health.status, 200)
  assert.equal(health.json.service, 'whisper-echo')
  assert.equal(health.json.version, pkg.version)
  assert.equal(health.headers.get('x-whisper-version'), pkg.version)
  assert.ok(health.headers.get('x-request-id'))
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(health.headers.get('x-frame-options'), 'DENY')

  const ready = await request(s.base, '/ready')
  assert.equal(ready.status, 200)
  assert.equal(ready.json.status, 'ready')
  const modules = validateRegistry()
  assert.equal(ready.json.modules, modules.length)
  assert.deepEqual(ready.json.module_names, modules.map(m => m.name))

  const plans = await request(s.base, '/v1/plans')
  assert.equal(plans.status, 200)
  assert.equal(plans.json.plans.length, 4)
  const premium = plans.json.plans.find(p => p.id === 'premium')
  assert.equal(premium.price_cad_month, 149)
  assert.equal(premium.features.webhooks, true)
  assert.equal(plans.json.market.currency, 'CAD')

  const spec = await request(s.base, '/openapi.json')
  assert.equal(spec.status, 200)
  assert.equal(spec.json.openapi, '3.1.0')
  assert.equal(spec.json.info.version, pkg.version)
  assert.deepEqual(spec.json.paths['/v1/ingest/{adapter}'].parameters[0].schema.enum,
    modules.filter(m => m.kind === 'adapter').map(m => m.name))
  assert.ok(spec.json.paths['/v1/notifications'])
  assert.ok(spec.json.paths['/v1/stream'])
  assert.ok(spec.json.paths['/v1/admin/keys'])

  const docs = await request(s.base, '/docs')
  assert.equal(docs.status, 200)
  assert.match(docs.headers.get('content-security-policy'), /default-src 'self'/)
  assert.match(docs.text, /WHISPER/)

  const root = await request(s.base, '/')
  assert.equal(root.status, 200)
  assert.match(root.text, /id="whisper-tab"/)
  assert.match(root.text, /id="echo-beacon"/)
  assert.match(root.text, /id="sonar"/)

  const missing = await request(s.base, '/nope')
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'not_found')
})

test('Authentification — clé absente, invalide, révoquée, admin', async t => {
  const s = await startServer()
  t.after(() => s.close())

  const none = await request(s.base, '/v1/me')
  assert.equal(none.status, 401)
  assert.equal(none.json.error.code, 'missing_key')
  assert.match(none.headers.get('www-authenticate'), /Bearer/)

  const bad = await request(s.base, '/v1/me', { token: 'wsk_0000000000.nimportequoi_0123456789abcdef' })
  assert.equal(bad.status, 401)
  assert.equal(bad.json.error.code, 'invalid_key')

  const admin = await request(s.base, '/v1/me', { token: ADMIN })
  assert.equal(admin.status, 200)
  assert.equal(admin.json.key.is_admin, true)
  assert.equal(admin.json.usage.unlimited, true)

  const issued = await createKey(s.base, { name: 'hermes', plan: 'pro' })
  assert.match(issued.token, /^wsk_[0-9a-f]{10}\.[A-Za-z0-9_-]+$/)
  assert.equal(issued.key.plan, 'pro')
  assert.equal(issued.key.status, 'active')
  assert.equal(JSON.stringify(issued.key).includes(issued.token), false)

  const me = await request(s.base, '/v1/me', { token: issued.token })
  assert.equal(me.status, 200)
  assert.equal(me.json.key.name, 'hermes')
  assert.equal(me.json.plan.id, 'pro')
  assert.equal(me.json.usage.limit, 5000)
  assert.equal(me.json.usage.used, 0)

  const list = await request(s.base, '/v1/admin/keys', { token: ADMIN })
  assert.equal(list.status, 200)
  assert.equal(list.json.keys.length, 1)
  assert.equal(JSON.stringify(list.json).includes(issued.token), false)

  const forbidden = await request(s.base, '/v1/admin/keys', { token: issued.token })
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.json.error.code, 'admin_required')

  const revoke = await request(s.base, `/v1/admin/keys/${issued.key.id}/revoke`, { method: 'POST', token: ADMIN })
  assert.equal(revoke.status, 200)
  assert.equal(revoke.json.key.status, 'revoked')

  const revoked = await request(s.base, '/v1/me', { token: issued.token })
  assert.equal(revoked.status, 401)
  assert.equal(revoked.json.error.code, 'key_revoked')
})

test('Cycle de vie d’une notification — créer, lire, marquer, rejeter, stats', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { token } = await createKey(s.base, { name: 'hermes', plan: 'pro' })

  const created = await request(s.base, '/v1/notifications', {
    method: 'POST', token,
    body: { title: 'Tâche terminée', body: 'Le rapport est prêt.', source: 'hermes', level: 'success', tags: ['a', 'b'], data: { session: 's1' } }
  })
  assert.equal(created.status, 201)
  assert.match(created.json.id, /^ntf_/)
  assert.equal(created.json.title, 'Tâche terminée')
  assert.equal(created.json.read, false)
  assert.deepEqual(created.json.tags, ['a', 'b'])
  assert.equal(created.headers.get('location'), `/v1/notifications/${created.json.id}`)
  assert.equal(created.headers.get('x-quota-limit'), '5000')
  assert.equal(created.headers.get('x-quota-remaining'), '4999')
  assert.ok(created.json.expires_at)

  const id = created.json.id
  const got = await request(s.base, `/v1/notifications/${id}`, { token })
  assert.equal(got.status, 200)
  assert.equal(got.json.id, id)

  const all = await request(s.base, '/v1/notifications', { token })
  assert.equal(all.status, 200)
  assert.equal(all.json.items.length, 1)
  assert.equal(all.json.next_cursor, null)

  const unread = await request(s.base, '/v1/notifications?unread=1', { token })
  assert.equal(unread.json.items.length, 1)
  const unread0 = await request(s.base, '/v1/notifications?unread=0', { token })
  assert.equal(unread0.json.items.length, 1)

  const stats = await request(s.base, '/v1/stats', { token })
  assert.equal(stats.json.total, 1)
  assert.equal(stats.json.unread, 1)
  assert.equal(stats.json.by_source[0].source, 'hermes')
  assert.equal(stats.json.by_level[0].level, 'success')

  const read = await request(s.base, `/v1/notifications/${id}`, { method: 'PATCH', token, body: { read: true } })
  assert.equal(read.status, 200)
  assert.equal(read.json.read, true)
  assert.ok(read.json.read_at)

  const afterStats = await request(s.base, '/v1/stats', { token })
  assert.equal(afterStats.json.unread, 0)

  const second = await request(s.base, '/v1/notifications', { method: 'POST', token, body: { title: 'Deux' } })
  assert.equal(second.status, 201)
  const readAll = await request(s.base, '/v1/notifications/read-all', { method: 'POST', token })
  assert.equal(readAll.status, 200)
  assert.equal(readAll.json.updated, 1)

  const dismissed = await request(s.base, `/v1/notifications/${id}`, { method: 'DELETE', token })
  assert.equal(dismissed.status, 200)
  assert.ok(dismissed.json.dismissed_at)
  const list2 = await request(s.base, '/v1/notifications', { token })
  assert.equal(list2.json.items.length, 1)
  assert.equal(list2.json.items[0].id, second.json.id)

  // isolation entre clés
  const other = await createKey(s.base, { name: 'autre', plan: 'pro' })
  const hidden = await request(s.base, `/v1/notifications/${second.json.id}`, { token: other.token })
  assert.equal(hidden.status, 404)
  const otherList = await request(s.base, '/v1/notifications', { token: other.token })
  assert.equal(otherList.json.items.length, 0)

  // admin voit tout
  const adminList = await request(s.base, '/v1/notifications', { token: ADMIN })
  assert.equal(adminList.status, 200)
  assert.ok(adminList.json.items.length >= 1)
})

test('Idempotence, pagination et validation', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { token } = await createKey(s.base, { name: 'hermes', plan: 'pro' })

  const headers = { 'idempotency-key': 'rapport-42' }
  const first = await request(s.base, '/v1/notifications', { method: 'POST', token, headers, body: { title: 'Rapport' } })
  assert.equal(first.status, 201)
  const replay = await request(s.base, '/v1/notifications', { method: 'POST', token, headers, body: { title: 'Rapport' } })
  assert.equal(replay.status, 200)
  assert.equal(replay.headers.get('idempotent-replayed'), 'true')
  assert.equal(replay.json.id, first.json.id)
  const otherKey = await createKey(s.base, { name: 'autre', plan: 'pro' })
  const sameHeaderOther = await request(s.base, '/v1/notifications', { method: 'POST', token: otherKey.token, headers, body: { title: 'Rapport' } })
  assert.equal(sameHeaderOther.status, 201)
  assert.notEqual(sameHeaderOther.json.id, first.json.id)

  for (let i = 0; i < 5; i++) {
    const r = await request(s.base, '/v1/notifications', { method: 'POST', token, body: { title: `N${i}`, source: i % 2 ? 'cline' : 'hermes' } })
    assert.equal(r.status, 201)
  }
  const page1 = await request(s.base, '/v1/notifications?limit=3', { token })
  assert.equal(page1.json.items.length, 3)
  assert.ok(page1.json.next_cursor)
  const page2 = await request(s.base, `/v1/notifications?limit=3&cursor=${page1.json.next_cursor}`, { token })
  assert.equal(page2.status, 200)
  assert.ok(page2.json.items.length >= 2)
  const ids1 = new Set(page1.json.items.map(i => i.id))
  assert.ok(page2.json.items.every(i => !ids1.has(i.id)))
  const filtered = await request(s.base, '/v1/notifications?source=cline', { token })
  assert.ok(filtered.json.items.every(i => i.source === 'cline'))
  const since = new Date(Date.now() + 3600000).toISOString()
  const empty = await request(s.base, `/v1/notifications?since=${encodeURIComponent(since)}`, { token })
  assert.equal(empty.json.items.length, 0)

  const cases = [
    { body: {}, status: 422 },
    { body: { title: '' }, status: 422 },
    { body: { title: 'x'.repeat(121) }, status: 422 },
    { body: { title: 'ok', level: 'boom' }, status: 422 },
    { body: { title: 'ok', source: 'Bad Source' }, status: 422 },
    { body: { title: 'ok', level: 'info', priority: 12 }, status: 422 },
    { body: { title: 'ok', deep_link: 'javascript:alert(1)' }, status: 422 },
    { body: { title: 'ok', tags: 'nope' }, status: 422 },
    { body: { title: 'ok', tags: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] }, status: 422 },
    { body: { title: 'ok', expires_at: '2000-01-01T00:00:00Z' }, status: 422 },
    { body: { title: 'ok', data: { blob: 'x'.repeat(17000) } }, status: 422 }
  ]
  for (const c of cases) {
    const res = await request(s.base, '/v1/notifications', { method: 'POST', token, body: c.body })
    assert.equal(res.status, c.status, JSON.stringify(c.body).slice(0, 80))
    assert.equal(res.json.error.code, 'validation_error')
    assert.ok(Array.isArray(res.json.error.details))
  }
  const notJson = await request(s.base, '/v1/notifications', { method: 'POST', token, headers: { 'content-type': 'text/plain' }, rawBody: 'hello' })
  assert.equal(notJson.status, 415)
  const badJson = await request(s.base, '/v1/notifications', { method: 'POST', token, rawBody: '{' })
  assert.equal(badJson.status, 400)
  assert.equal(badJson.json.error.code, 'invalid_json')

  const patchBad = await request(s.base, `/v1/notifications/${first.json.id}`, { method: 'PATCH', token, body: { read: 'yes' } })
  assert.equal(patchBad.status, 422)
  const patchEmpty = await request(s.base, `/v1/notifications/${first.json.id}`, { method: 'PATCH', token, body: {} })
  assert.equal(patchEmpty.status, 422)
  const missing = await request(s.base, '/v1/notifications/ntf_missing', { token })
  assert.equal(missing.status, 404)
})

test('CORS — même origine autorisée, origine tierce refusée', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const same = await request(s.base, '/health', { headers: { origin: s.base } })
  assert.equal(same.headers.get('access-control-allow-origin'), s.base)
  const evil = await request(s.base, '/health', { headers: { origin: 'https://evil.example' } })
  assert.equal(evil.headers.get('access-control-allow-origin'), null)
  const preflight = await request(s.base, '/v1/notifications', { method: 'OPTIONS', headers: { origin: s.base, 'access-control-request-method': 'POST' } })
  assert.equal(preflight.status, 204)
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/)
})
