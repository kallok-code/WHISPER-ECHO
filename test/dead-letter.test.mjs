import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDeadLetters } from '../src/dead-letter.mjs'
import { openStore } from '../src/store.mjs'

const at = '2026-12-15T08:00:00.000Z'
const clock = () => new Date(at)
const endpoint = 'https://receiver.invalid/private-path'
const payload = '{"event":"notification.created","body":"contenu privé 🔔"}'

function fixture(t, file = false) {
  const dir = file && mkdtempSync(join(tmpdir(), 'whisper-dead-'))
  const db = dir ? join(dir, 'lab.sqlite') : ':memory:'
  let store = openStore(db)
  t.after(() => {
    store.close()
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const dead = createDeadLetters(store, clock)
  store.run(`INSERT INTO webhooks(id, key_id, url, secret, events, created_at)
    VALUES ('hook','owner',?,'synthetic-private','["*"]',?)`, [endpoint, at])
  store.run(`INSERT INTO notifications(id, key_id, source, title, created_at, expires_at)
    VALUES ('note','owner','lab','Test',?,'2026-12-16T08:00:00.000Z')`, [at])
  store.run(`INSERT INTO webhook_outbox(delivery_id, webhook_id, notification_id, event, payload, attempt, log_id, due_ms)
    VALUES ('delivery','hook','note','notification.created',?,2,42,1)`, [payload])
  const queued = () => store.get('SELECT * FROM webhook_outbox')
  const job = queued()
  const park = (reason = 'http_503') => store.tx(() => dead.park(job, reason, at))
  const reopen = () => {
    store.close()
    store = openStore(db)
    return createDeadLetters(store, clock)
  }
  return { store, dead, queued, job, park, reopen }
}

test('Échecs webhooks — bail obsolète sans effet et transfert fidèle sous transaction', t => {
  const { store, dead, queued, job } = fixture(t)
  assert.throws(() => dead.park(job, 'timeout'), /transaction/)
  for (const log_id of [41, null]) {
    assert.equal(store.tx(() => dead.park({ ...job, log_id }, 'timeout')), false)
    assert.deepEqual(queued(), job)
    assert.deepEqual(dead.list(), [])
  }
  assert.equal(store.tx(() => dead.park({ ...job, payload: 'différent' }, 'timeout')), true)
  assert.equal(queued(), undefined)
  assert.equal(store.tx(() => dead.park(job, 'failed')), false)
  assert.equal(store.get('SELECT payload FROM webhook_dead_letters').payload, payload)
  assert.deepEqual({ ...dead.list()[0] }, {
    delivery_id: 'delivery', webhook_id: 'hook', notification_id: 'note',
    event: 'notification.created', attempt: 2, reason: 'timeout', parked_at: at
  })
})

test('Échecs webhooks — redémarrage puis une seule remise en file sans divulgation', t => {
  const { park, reopen, queued } = fixture(t, true)
  assert.equal(park('erreur privée ' + endpoint), true)
  const dead = reopen()
  const listed = dead.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].reason, 'failed')
  assert.doesNotMatch(JSON.stringify(listed), /private|privé|payload|secret|url/)
  let checks = 0
  const allow = (owner, url) => {
    checks++
    assert.equal(owner, 'owner')
    assert.equal(url, endpoint)
    return true
  }
  assert.equal(dead.replay('delivery', allow), true)
  assert.equal(dead.replay('delivery', allow), false)
  assert.equal(checks, 1)
  const row = queued()
  assert.equal(row.delivery_id, 'delivery')
  assert.equal(row.payload, payload)
  assert.equal(row.attempt, 0)
  assert.equal(row.log_id, null)
  assert.ok(row.due_ms <= Date.now())
  assert.deepEqual(dead.list(), [])
})

test('Échecs webhooks — refus si clé différente, cible inactive, expiration ou droit absent', t => {
  const { store, dead, queued, park } = fixture(t)
  park()
  for (const allow of [undefined, () => false, () => 1, async () => true]) {
    assert.equal(dead.replay('delivery', allow), false)
  }
  const unexpected = () => assert.fail('Le contrôle aurait dû refuser avant autorisation')
  store.run("UPDATE webhooks SET key_id = 'different'")
  assert.equal(dead.replay('delivery', unexpected), false)
  store.run("UPDATE webhooks SET key_id = 'owner', active = 0")
  assert.equal(dead.replay('delivery', unexpected), false)
  store.run('UPDATE webhooks SET active = 1')
  store.run('UPDATE notifications SET expires_at = ?', [at])
  assert.equal(dead.replay('delivery', unexpected), false)
  assert.equal(queued(), undefined)
  assert.equal(dead.list().length, 1)
})

test('Échecs webhooks — rollback des deux transferts en cas de panne', t => {
  const { store, dead, queued, job, park } = fixture(t)
  assert.throws(() => store.tx(() => {
    dead.park(job, 'failed')
    throw new Error('annulation')
  }), /annulation/)
  assert.deepEqual(queued(), job)
  assert.deepEqual(dead.list(), [])
  park()
  store.raw.exec(`CREATE TEMP TRIGGER fail_replay BEFORE DELETE ON webhook_dead_letters
    BEGIN SELECT RAISE(ABORT, 'annulation'); END`)
  assert.throws(() => dead.replay('delivery', () => true), /annulation/)
  assert.equal(queued(), undefined)
  assert.equal(dead.list().length, 1)
})

for (const table of ['notifications', 'webhooks']) {
  test(`Échecs webhooks — suppression en cascade depuis ${table}`, t => {
    const { store, dead, park } = fixture(t)
    park()
    store.run(`DELETE FROM ${table}`)
    assert.deepEqual(dead.list(), [])
    assert.equal(dead.replay('delivery', () => true), false)
  })
}
