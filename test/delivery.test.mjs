import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCore as openCore } from '../src/core.mjs'
const createCore = options => openCore({ ...options, allowLoopbackForTests: true })
import { verifyWebhookSignature } from '../src/security.mjs'

function account(core, plan = 'pro') {
  const { token } = core.createKey({ name: 'lab', plan })
  return core.resolveIdentity(token).identity
}

function database(t, closeCurrent) {
  const dir = mkdtempSync(join(tmpdir(), 'whisper-delivery-'))
  // Windows interdit de supprimer un fichier SQLite encore ouvert.
  t.after(() => {
    closeCurrent()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 })
  })
  return join(dir, 'test.sqlite')
}

async function receiver(t, statuses) {
  const events = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString()
    events.push({ headers: req.headers, raw, data: JSON.parse(raw) })
    if (statuses[events.length - 1] === 'stall') return
    res.writeHead(statuses[events.length - 1] ?? 200)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => {
    server.closeAllConnections()
    server.close(resolve)
  }))
  return { events, url: `http://127.0.0.1:${server.address().port}/receive` }
}

test('Rétention — expiration effective aux lectures, modifications, marquage global et rejeu', t => {
  let time = Date.parse('2026-01-02T00:00:00Z')
  const core = createCore({ now: () => new Date(time) })
  t.after(() => core.close())
  const owner = account(core, 'free')
  const body = { title: 'Éphémère' }
  const opts = { idempotencyKey: 'inbox:1' }
  const first = core.createNotification(owner, body, opts).notification
  assert.equal(first.expires_at, '2026-01-09T00:00:00.000Z')
  time += 7 * 86400000
  assert.throws(() => core.getNotification(owner, first.id), { status: 404 })
  assert.throws(() => core.updateNotification(owner, first.id, { read: true }), { status: 404 })
  assert.deepEqual(core.readAll(owner), { updated: 0 })
  const second = core.createNotification(owner, body, opts)
  assert.equal(second.status, 201)
  assert.notEqual(second.notification.id, first.id)
  assert.equal(core.usageFor(owner).used, 2)
})

test('Livraison — 503 puis redémarrage, même événement signé, succès sans autre envoi', async t => {
  const { events, url } = await receiver(t, [503, 204])
  let core
  const dbPath = database(t, () => core?.close())
  core = createCore({ dbPath })
  const owner = account(core)
  const hook = core.createWebhook(owner, { url })
  const opts = { idempotencyKey: 'stable' }
  const created = core.createNotification(owner, { title: 'Rappel' }, opts)
  assert.equal(core.createNotification(owner, { title: 'Rappel' }, opts).status, 200)
  for (let i = 0; i < 150 && !core.store.get("SELECT id FROM webhook_deliveries WHERE status='failed'"); i++) await sleep(5)
  assert.equal(events.length, 1)
  core.close()
  core = createCore({ dbPath })
  await core.whenIdle()
  assert.equal(events.length, 2)
  assert.equal(events[0].headers['x-whisper-delivery'], events[1].headers['x-whisper-delivery'])
  assert.equal(events[0].raw, events[1].raw)
  assert.equal(events[1].data.notification.id, created.notification.id)
  for (const e of events) assert.ok(verifyWebhookSignature(e.headers['x-whisper-signature'], hook.secret, e.raw))
  const attempts = core.store.all('SELECT * FROM webhook_deliveries ORDER BY id')
  assert.deepEqual(attempts.map(a => [a.status, a.attempt, a.response_code]), [['failed', 1, 503], ['delivered', 2, 204]])
  core.close()
  core = createCore({ dbPath })
  await core.whenIdle()
  assert.equal(events.length, 2)
  assert.equal(core.getNotification(owner, created.notification.id).title, 'Rappel')
})

test('Livraison — conserver les changements avant fermeture, isoler les clés et borner les échecs', async t => {
  const { events, url } = await receiver(t, [503, 503])
  let core
  const dbPath = database(t, () => core?.close())
  core = createCore({ dbPath })
  const owner = account(core)
  const other = account(core)
  core.createWebhook(owner, { url, events: ['notification.read'] })
  const message = core.createNotification(owner, { title: 'Test' }).notification
  core.createNotification(other, { title: 'Autre compte' })
  core.updateNotification(owner, message.id, { read: true })
  core.updateNotification(owner, message.id, { read: true })
  core.close()
  core = createCore({ dbPath })
  await core.whenIdle()
  assert.equal(events.length, 2)
  assert.ok(events.every(e => e.data.event === 'notification.read' && e.data.notification.id === message.id))
  assert.equal(core.store.get('SELECT COUNT(*) AS n FROM webhook_outbox').n, 0)
  core.close()
  core = createCore({ dbPath })
  await core.whenIdle()
  assert.equal(events.length, 2)
})

test('Livraison — révocation, suppression, déclassement et expiration bloquent les envois en attente', async t => {
  const { events, url } = await receiver(t, [])
  let core
  const dbPath = database(t, () => core?.close())
  let time = Date.now()
  const options = { dbPath, now: () => new Date(time) }
  core = createCore(options)
  for (const action of ['revoke', 'delete', 'free', 'expire']) {
    const owner = account(core)
    const hook = core.createWebhook(owner, { url })
    const expires_at = action === 'expire' ? new Date(time + 1000).toISOString() : undefined
    core.createNotification(owner, { title: action, expires_at })
    if (action === 'revoke') core.revokeKey(owner.id)
    if (action === 'delete') core.deleteWebhook(owner, hook.id)
    if (action === 'free') core.changePlan(owner.id, 'free')
  }
  core.close()
  time += 1500
  core = createCore(options)
  await core.whenIdle()
  assert.equal(events.length, 0)
  assert.equal(core.store.get('SELECT COUNT(*) AS n FROM notifications').n, 3)
  assert.equal(core.store.get('SELECT COUNT(*) AS n FROM webhook_outbox').n, 0)
})

test('Livraison — panne de la file, annulation intégrale de la mutation et du quota', async t => {
  const { events, url } = await receiver(t, [])
  const core = createCore()
  t.after(() => core.close())
  const owner = account(core)
  core.createWebhook(owner, { url, events: ['*'] })
  core.store.raw.exec(`CREATE TEMP TRIGGER reject_job BEFORE INSERT ON webhook_outbox
    BEGIN SELECT RAISE(ABORT, 'file indisponible'); END`)
  assert.throws(() => core.createNotification(owner, { title: 'Essai' }), /file indisponible/)
  assert.equal(core.usageFor(owner).used, 0)
  assert.equal(core.stats(owner).total, 0)
  assert.equal(events.length, 0)
})

test('Livraison — reprise SQLite après arrêt du processus entre COMMIT et envoi', async t => {
  const { events, url } = await receiver(t, [204])
  let core
  const dbPath = database(t, () => core?.close())
  const script = `
    import { createCore } from './src/core.mjs'
    const core = createCore({ dbPath: process.argv[1], allowLoopbackForTests: true })
    const key = core.createKey({ name: 'lab', plan: 'pro' })
    const owner = core.resolveIdentity(key.token).identity
    core.createWebhook(owner, { url: process.argv[2] })
    core.createNotification(owner, { title: 'Reprise' })
    process.exit(0)
  `
  execFileSync(process.execPath, ['--input-type=module', '-e', script, dbPath, url], {
    cwd: new URL('../', import.meta.url), timeout: 5000
  })
  core = createCore({ dbPath })
  assert.equal(core.store.get('SELECT COUNT(*) AS n FROM webhook_outbox').n, 1)
  await core.whenIdle()
  assert.equal(events.length, 1)
  assert.equal(events[0].data.notification.title, 'Reprise')
  assert.equal(core.store.get('SELECT count FROM usage').count, 1)
})

test('Livraison — fermeture en vol, un seul nouvel essai avec le même identifiant', async t => {
  const { events, url } = await receiver(t, ['stall', 204])
  let core
  const dbPath = database(t, () => core?.close())
  core = createCore({ dbPath })
  const owner = account(core)
  core.createWebhook(owner, { url })
  core.createNotification(owner, { title: 'En cours' })
  for (let i = 0; i < 200 && events.length === 0; i++) await sleep(5)
  assert.equal(events.length, 1)
  core.close()
  core = createCore({ dbPath })
  await core.whenIdle()
  assert.equal(events.length, 2)
  assert.equal(events[0].headers['x-whisper-delivery'], events[1].headers['x-whisper-delivery'])
  assert.deepEqual(core.store.all('SELECT status FROM webhook_deliveries ORDER BY id').map(r => r.status),
    ['unknown', 'delivered'])
})

test('Livraison — silence du récepteur local, délai de 4 s puis réussite', { timeout: 10000 }, async t => {
  const { events, url } = await receiver(t, ['stall', 204])
  const core = createCore()
  t.after(() => core.close())
  const owner = account(core)
  core.createWebhook(owner, { url })
  core.createNotification(owner, { title: 'Délai maximal' })
  await core.whenIdle()
  const attempts = core.store.all('SELECT attempt, status, error FROM webhook_deliveries ORDER BY id')
  assert.deepEqual(attempts.map(a => [a.attempt, a.status, a.error]),
    [[1, 'failed', 'timeout'], [2, 'delivered', null]])
  assert.equal(events.length, 2)
})

test('Rétention — purger les reçus du message expiré et préserver les autres', async t => {
  const {url} = await receiver(t, [204, 204])
  let now = Date.now()
  const core = createCore({now: () => new Date(now)})
  t.after(() => core.close())
  const accountA = account(core)
  core.createWebhook(accountA,{url})
  const create = fields => core.createNotification(accountA,fields).notification.id
  const first = create({title:'Premier',expires_at:new Date(now+12000).toISOString()})
  const second = create({title:'Deuxième'})
  await core.whenIdle()
  const receipts = id => core.store.get('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE notification_id=?',[id]).n
  assert.equal(receipts(first),1)
  now += 12001
  core.pruneExpired()
  assert.equal(receipts(first),0)
  assert.equal(receipts(second),1)
  assert.equal(core.usageFor(accountA).used,2)
})

test('Livraison — trois refus, reprise volontaire après redémarrage, mêmes octets et aucun doublon', async t => {
  const { url, events } = await receiver(t, [503, 503, 503, 204])
  let core
  const dbPath = database(t, () => core?.close())
  core = createCore({dbPath, webhookAttempts:3})
  const owner = account(core)
  const hook = core.createWebhook(owner, {url})
  core.createNotification(owner, {title:'Exemple de reprise'})
  await core.whenIdle()
  const [failed] = core.listFailedDeliveries()
  assert.equal(failed.reason, 'http_503')
  assert.equal(failed.attempt, 3)
  assert.equal(events.length, 3)
  const times = core.store.all('SELECT created_at FROM webhook_deliveries ORDER BY id').map(x=>Date.parse(x.created_at))
  assert.ok(times[1] - times[0] >= 250)
  assert.ok(times[2] - times[1] >= 500)
  assert.equal(core.store.get('SELECT COUNT(*) AS n FROM webhook_outbox').n, 0)
  core.close()
  core = openCore({dbPath}) // sans autorisation locale de test
  assert.equal(core.replayDelivery(failed.delivery_id), false)
  assert.equal(core.listFailedDeliveries().length, 1)
  core.close()
  core = createCore({dbPath})
  await core.whenIdle()
  assert.equal(events.length, 3)
  assert.equal(core.replayDelivery(failed.delivery_id), true)
  assert.equal(core.replayDelivery(failed.delivery_id), false)
  await core.whenIdle()
  assert.equal(events.length, 4)
  assert.deepEqual(core.listFailedDeliveries(), [])
  for (const event of events) {
    assert.equal(event.headers['x-whisper-delivery'], failed.delivery_id)
    assert.equal(event.raw, events[0].raw)
    assert.ok(verifyWebhookSignature(event.headers['x-whisper-signature'], hook.secret, event.raw))
  }
  assert.equal(core.usageFor(owner).used, 1)
})

test('Livraison — au démarrage une destination retirée reste bloquée sans contact', async t => {
  const {url,events} = await receiver(t, [204])
  let core
  const dbPath = database(t, () => core?.close())
  core = createCore({dbPath})
  const owner = account(core)
  core.createWebhook(owner, {url})
  core.createNotification(owner, {title:'Test du retrait'})
  core.close()
  core = openCore({dbPath})
  await core.whenIdle()
  assert.equal(events.length, 0)
  const [failed] = core.listFailedDeliveries()
  assert.equal(failed.reason, 'target_denied')
  assert.equal(core.replayDelivery(failed.delivery_id), false)
  core.revokeKey(owner.id)
  assert.deepEqual(core.listFailedDeliveries(), [])
})

test('Rétention — rejet masqué, restauration possible avant échéance et suppression au redémarrage', t => {
  let time = Date.now(), core
  const dbPath = database(t, () => core?.close())
  const options = {dbPath, now:()=>new Date(time)}
  core = createCore(options)
  const owner = account(core,'free')
  const id = core.createNotification(owner,{title:'Test rejet'}).notification.id
  core.updateNotification(owner,id,{dismissed:true})
  assert.equal(core.listNotifications(owner).items.length,0)
  core.updateNotification(owner,id,{dismissed:false})
  assert.equal(core.listNotifications(owner).items.length,1)
  core.updateNotification(owner,id,{dismissed:true})
  core.close()
  time += 7*86400000+1
  core = createCore(options)
  assert.equal(core.store.get('SELECT COUNT(*) AS n FROM notifications WHERE id=?',[id]).n,0)
})
