import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCore } from '../src/core.mjs'
import { clonePlans, request, startServer } from './helpers.mjs'

function owner(core, name) {
  const { token } = core.createKey({ name })
  return core.resolveIdentity(token).identity
}

function fixture(t) {
  const plans = clonePlans()
  plans.plans.free.quota_month = 2
  const core = createCore({ plans })
  t.after(() => core.close())
  const a = owner(core, 'Alice'), b = owner(core, 'Bob')
  const events = [], sql = []
  const db = core.store.raw
  const exec = db.exec.bind(db)
  db.exec = statement => {
    sql.push(statement)
    return exec(statement)
  }
  core.subscribe({
    write(message) {
      if (message.startsWith('event: notification\n')) events.push({ message, inTx: db.isTransaction })
    },
    end() {}
  }, core.adminIdentity())
  // Figer seulement le budget de regroupement pour rendre le découpage indépendant du CPU.
  t.mock.method(performance, 'now', () => 0)
  return { core, a, b, events, sql, db }
}

test('Lot — deux comptes, quota, rejeu et erreur après insertion isolés par SAVEPOINT', async t => {
  const { core, a, b, events, sql, db } = fixture(t)
  db.exec(`CREATE TRIGGER fail_one AFTER INSERT ON notifications WHEN NEW.title='Échec'
    BEGIN SELECT RAISE(FAIL,'échec local'); END`)
  const send = (identity, title) => core.queueNotification(identity, { title }, { idempotencyKey: title })
  const results = await Promise.allSettled([
    send(a, 'Un'), send(a, 'Échec'), send(a, 'Deux'), send(a, 'Trois'),
    send(a, 'Un'), send(b, 'Un'), send(b, '')
  ])
  assert.deepEqual(results.map(r => r.value?.result.status ?? r.reason?.status ?? 500), [201, 500, 201, 402, 200, 201, 422])
  assert.equal(results[0].value.result.notification.id, results[4].value.result.notification.id)
  assert.notEqual(results[0].value.result.notification.id, results[5].value.result.notification.id)
  assert.deepEqual(results.filter(r => r.value).map(r => r.value.usage.used), [1, 2, 2, 1])
  assert.equal(core.usageFor(a).used, 2)
  assert.equal(core.usageFor(b).used, 1)
  assert.equal(core.store.get('SELECT count(*) n FROM notifications').n, 3)
  assert.equal(sql.filter(q => q === 'BEGIN IMMEDIATE').length, 1)
  assert.equal(sql.filter(q => q === 'COMMIT').length, 1)
  assert.equal(sql.filter(q => q.startsWith('SAVEPOINT ')).length, 7)
  assert.equal(events.length, 3)
  assert.ok(events.every(e => e.inTx === false && !e.message.includes('Échec')))
})

test('Lot — contrainte différée refusée par COMMIT, aucune réponse positive ni événement', async t => {
  const { core, a, b, events, sql, db } = fixture(t)
  db.exec(`CREATE TABLE deferred_check (owner TEXT REFERENCES api_keys(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER defer_one AFTER INSERT ON notifications WHEN NEW.title='Échec'
    BEGIN INSERT INTO deferred_check VALUES ('absent'); END`)
  const results = await Promise.allSettled([
    core.queueNotification(a, { title: 'Échec' }),
    core.queueNotification(b, { title: 'Valide' }),
    core.queueNotification(b, { title: '' })
  ])
  for (const result of results) {
    assert.equal(result.status, 'rejected')
    assert.match(result.reason.message, /FOREIGN KEY/)
  }
  assert.deepEqual(sql.slice(-2), ['COMMIT', 'ROLLBACK'])
  assert.equal(events.length, 0)
  assert.equal(core.store.get('SELECT count(*) n FROM notifications').n, 0)
  assert.equal(core.store.get('SELECT count(*) n FROM usage').n, 0)
  const next = await core.queueNotification(b, { title: 'Reprise' })
  assert.equal(next.result.status, 201)
  assert.equal(events.length, 1)
})

test('Lot — révocation et retrait des droits pendant le tour d’attente', async t => {
  const { core, a, b, events } = fixture(t)
  const first = core.queueNotification(a, { title: 'Refus' })
  const second = core.queueNotification(b, { title: 'Privé' })
  core.revokeKey(a.id)
  core.store.run('UPDATE api_keys SET scopes=? WHERE id=?', [JSON.stringify(['notify:write']), b.id])
  await assert.rejects(first, { status: 401, code: 'key_revoked' })
  assert.equal((await second).usage, null)
  const stopped = core.queueNotification(b, { title: 'Refus' })
  core.store.run("UPDATE api_keys SET scopes='[]' WHERE id=?", [b.id])
  await assert.rejects(stopped, { status: 403, code: 'forbidden_scope' })
  assert.equal(events.length, 1)
})

test('Lot — seize éléments maximum puis écriture isolée, fermeture et réouverture', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'whisper-batch-'))
  const dbPath = join(dir, 'test.sqlite')
  const core = createCore({ dbPath })
  t.after(() => { core.close(); rmSync(dir, { recursive: true, force: true }) })
  t.mock.method(performance, 'now', () => 0)
  const admin = core.adminIdentity()
  const all = Array.from({ length: 17 }, (_, i) => core.queueNotification(admin, { title: 'n' + i }))
  assert.equal(core.usageFor(admin).used, 16)
  core.close()
  assert.equal((await Promise.all(all)).length, 17)
  await assert.rejects(core.queueNotification(admin, { title: 'Trop tard' }), {status: 503})
  const reopened = createCore({ dbPath })
  try {
    assert.equal(reopened.usageFor(admin).used, 17)
    assert.equal(reopened.listNotifications(admin).items.length, 17)
  } finally { reopened.close() }
})

test('Lot HTTP — /me ciblé, puis arrêt du serveur avec une réponse en attente', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { key, token } = s.core.createKey({ name: 'Arrêt' })
  s.core.listKeys = () => assert.fail('lecture de toutes les clés')
  const me = await request(s.base, '/v1/me', { token })
  assert.equal(me.json.key.created_at, key.created_at)
  const enqueue = s.core.queueNotification
  let stopped
  s.core.queueNotification = (...args) => {
    const result = enqueue(...args)
    queueMicrotask(() => { stopped = s.app.close() })
    return result
  }
  const response = await request(s.base, '/v1/notifications', { method: 'POST', token, body: { title: 'Dernier' } })
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('x-quota-used'), '1')
  assert.ok(stopped)
  await stopped
  assert.equal(s.core.store.get('SELECT id FROM notifications').id, response.json.id)
})

test('Ingestion Hermes • quota du COMMIT, sans lecture tardive ni fausse erreur après enregistrement', async t=>{
  const s=await startServer()
  t.after(()=>s.close())
  const {token}=s.core.createKey({name:'Hermes'})
  const id=s.core.resolveIdentity(token).identity
  const usage=s.core.usageFor
  s.core.usageFor=()=>{throw new Error('lecture externe indisponible')}
  const send=()=>request(s.base,'/v1/ingest/hermes',{method:'POST',token,body:{title:'Essai',message:'Signal'},
    headers:{'idempotency-key':'tour-01'}})
  const first=await send()
  assert.equal(first.status,201)
  const again=await send()
  assert.equal(again.status,200)
  assert.equal(first.json.id,again.json.id)
  assert.equal(usage(id).used,1)
})
