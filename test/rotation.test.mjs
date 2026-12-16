import test from 'node:test'
import assert from 'node:assert/strict'
import { createRotation } from '../src/rotation.mjs'
import { createCore } from '../src/core.mjs'
import { parseApiKey, sha256Hex } from '../src/security.mjs'
import { ADMIN, createKey, request, startServer } from './helpers.mjs'

function setup(t) {
  let clock = Date.parse('2026-12-31T23:59:58.123Z')
  const now = () => new Date(clock)
  const core = createCore({ now })
  t.after(() => core.close())
  const { store } = core
  const rotation = createRotation(store, now)
  const { key, token } = core.createKey({ name: 'Exemple', plan: 'pro' })
  const entries = []
  function audit(entry) {
    assert.equal(store.raw.isTransaction, true)
    assert.deepEqual(entry, { keyId: key.id, at: now().toISOString() })
    entries.push(entry)
  }
  return {
    core, store, rotation, id: key.id, token, audit, entries, now,
    advance(ms) { clock += ms },
    lookup(value) { return rotation.lookupPrevious(parseApiKey(value).prefix, sha256Hex(value)) },
    oldCount() { return store.get('SELECT COUNT(*) AS n FROM api_key_grace').n }
  }
}

test('Rotation · grâce de 300 s, échéance exclusive et purge répétable', t => {
  const f = setup(t)
  const next = f.rotation.rotate(f.id, 300, f.audit)
  assert.ok(parseApiKey(next.token) && next.token !== f.token)
  assert.equal(next.previous_valid_until, '2027-01-01T00:04:58.123Z')
  assert.equal(f.entries.length, 1)
  const previous = f.store.get('SELECT * FROM api_key_grace')
  assert.deepEqual(Object.keys(previous).sort(), ['hash', 'key_id', 'prefix', 'valid_until'])
  assert.ok(previous.hash === sha256Hex(f.token))
  assert.equal(previous.prefix, parseApiKey(f.token).prefix)
  assert.equal(f.rotation.lookupPrevious(previous.prefix, sha256Hex(next.token)), null)
  assert.equal(f.rotation.lookupPrevious(previous.prefix, 'invalide'), null)
  f.core.changePlan(f.id, 'business')
  f.advance(299999)
  assert.equal(f.rotation.prune(), 0)
  const active = f.lookup(f.token)
  assert.equal(active.id, f.id)
  assert.equal(active.plan, 'business')
  assert.ok(active.hash === sha256Hex(next.token))
  assert.ok(!Object.hasOwn(active, 'previous_hash'))
  const previousIdentity = f.core.resolveIdentity(f.token).identity
  assert.equal(previousIdentity.id, f.id)
  f.advance(1)
  assert.equal(f.lookup(f.token), null)
  assert.equal(f.core.resolveIdentity(f.token).error, 'invalid_key')
  assert.throws(() => f.core.stats(previousIdentity), { status: 401, code: 'invalid_key' })
  assert.equal(f.oldCount(), 1)
  assert.equal(f.rotation.prune(), 1)
  assert.equal(f.rotation.prune(), 0)
  assert.equal(f.oldCount(), 0)
})

test('Rotation · seule la génération précédente bénéficie de la grâce', t => {
  const f = setup(t)
  const second = f.rotation.rotate(f.id, 60, f.audit)
  f.advance(1000)
  const third = f.rotation.rotate(f.id, 5, f.audit)
  assert.equal(f.oldCount(), 1)
  assert.equal(f.lookup(f.token), null)
  assert.equal(f.lookup(second.token).id, f.id)
  const last = f.rotation.rotate(f.id, undefined, f.audit)
  assert.equal(last.previous_valid_until, null)
  assert.equal(f.oldCount(), 0)
  assert.equal(f.lookup(second.token), null)
  assert.equal(f.lookup(third.token), null)
  assert.equal(f.core.resolveIdentity(last.token).identity.id, f.id)
  assert.equal(f.entries.length, 3)
})

test('Rotation · suppression isolée et répétable, révocation des deux secrets', t => {
  const f = setup(t)
  const other = f.core.createKey({ name: 'Autre' })
  f.rotation.rotate(other.key.id, 20, () => {})
  const next = f.rotation.rotate(f.id, 30, f.audit)
  assert.equal(f.rotation.clear(other.key.id), 1)
  assert.equal(f.rotation.clear(other.key.id), 0)
  assert.equal(f.lookup(other.token), null)
  assert.equal(f.lookup(f.token).id, f.id)
  f.core.revokeKey(f.id)
  f.core.revokeKey(f.id)
  assert.equal(f.oldCount(), 0)
  assert.equal(f.lookup(f.token), null)
  assert.equal(f.core.resolveIdentity(next.token).error, 'key_revoked')
  assert.throws(() => f.rotation.rotate(f.id, 0, f.audit), { status: 409, code: 'key_revoked' })
  assert.equal(f.entries.length, 1)
})

test('Rotation · entrées refusées sans changement de secret ni journal', t => {
  const f = setup(t)
  for (const seconds of [-1, 301, 1.1, '1', null, true, NaN, Infinity, [], {}]) {
    assert.throws(() => f.rotation.rotate(f.id, seconds, f.audit), { status: 422, code: 'validation_error' })
  }
  assert.throws(() => f.rotation.rotate('absente', 0, f.audit), { status: 404, code: 'not_found' })
  assert.throws(() => f.rotation.rotate(f.id, 1), TypeError)
  assert.throws(() => f.rotation.rotate(f.id, 1, async () => {}), TypeError)
  assert.equal(f.entries.length, 0)
  assert.equal(f.oldCount(), 0)
  assert.equal(f.core.resolveIdentity(f.token).identity.id, f.id)
})

test('Rotation · une panne du journal restaure le secret courant et la grâce existante', t => {
  const f = setup(t)
  const next = f.rotation.rotate(f.id, 60, f.audit)
  f.advance(1000)
  assert.throws(() => f.rotation.rotate(f.id, 0, () => {
    assert.equal(f.oldCount(), 0)
    throw new Error('Journal indisponible')
  }), /Journal indisponible/)
  assert.equal(f.lookup(f.token).id, f.id)
  assert.equal(f.core.resolveIdentity(next.token).identity.id, f.id)
  assert.equal(f.store.get('SELECT valid_until FROM api_key_grace').valid_until, next.previous_valid_until)
})

async function http(t) {
  const server = await startServer()
  t.after(() => server.close())
  const { key, token } = await createKey(server.base, { plan: 'pro', scopes: ['notify:read', 'notify:write'] })
  const path = '/v1/admin/keys/' + key.id
  const rotate = (body, actor = ADMIN) => request(server.base, path + '/rotate', { token: actor, method: 'POST', body })
  const me = actor => request(server.base, '/v1/me', { token: actor })
  const records = () => server.core.store.all('SELECT * FROM admin_audit ORDER BY id')
  return { ...server, key, token, path, rotate, me, records }
}

test('HTTP rotation · identité, droits, quota et dédoublonnage conservés sans grâce', async t => {
  const f = await http(t)
  const post = token => request(f.base, '/v1/notifications', {
    token, method: 'POST', body: { title: 'Témoin' }, headers: { 'Idempotency-Key': 'rotation-1' }
  })
  const first = await post(f.token)
  assert.equal(first.status, 201)
  const rotated = await f.rotate({})
  assert.equal(rotated.status, 200)
  assert.equal(rotated.headers.get('cache-control'), 'no-store')
  assert.equal(rotated.json.previous_valid_until, null)
  const next = rotated.json.token
  assert.ok(parseApiKey(next) && next !== f.token)
  assert.equal((await f.me(f.token)).status, 401)
  const me = await f.me(next)
  assert.equal(me.status, 200)
  assert.equal(me.json.key.id, f.key.id)
  assert.notEqual(me.json.key.prefix, f.key.prefix)
  assert.equal(me.json.key.plan, f.key.plan)
  assert.deepEqual(me.json.key.scopes, f.key.scopes)
  assert.equal(me.json.usage.used, 1)
  const replay = await post(next)
  assert.equal(replay.status, 200)
  assert.equal(replay.json.id, first.json.id)
  assert.equal((await f.me(next)).json.usage.used, 1)
  assert.deepEqual(f.records().map(r => r.action), ['create', 'rotate'])
  assert.equal(f.records()[1].request_id, rotated.headers.get('x-request-id'))
  const listed = await request(f.base, '/v1/admin/keys', { token: ADMIN })
  assert.equal(listed.json.keys.length, 1)
  const publicData = JSON.stringify([listed.json, f.records(), me.json])
  for (const secret of [f.token, next]) {
    assert.ok(!publicData.includes(secret))
    assert.ok(!publicData.includes(sha256Hex(secret)))
  }
})

test('HTTP rotation · refus, nouvelle rotation et révocation sans doublon au journal', async t => {
  const f = await http(t)
  const refused = await f.rotate({}, f.token)
  assert.equal(refused.status, 403)
  assert.equal(refused.json.error.code, 'admin_required')
  for (const grace_seconds of [-1, 301, 1.5, '5', null]) {
    assert.equal((await f.rotate({ grace_seconds })).status, 422)
  }
  assert.equal(f.records().length, 1)
  const second = await f.rotate({ grace_seconds: 300 })
  assert.equal(second.status, 200)
  assert.equal((await f.me(f.token)).status, 200)
  const third = await f.rotate({ grace_seconds: 300 })
  assert.equal(third.status, 200)
  assert.equal((await f.me(f.token)).status, 401)
  assert.equal((await f.me(second.json.token)).status, 200)
  assert.equal((await f.me(third.json.token)).status, 200)
  for (let i = 0; i < 2; i++) {
    const result = await request(f.base, f.path + '/revoke', { token: ADMIN, method: 'POST' })
    assert.equal(result.status, 200)
  }
  assert.equal((await f.me(second.json.token)).status, 401)
  assert.equal((await f.me(third.json.token)).status, 401)
  assert.equal((await f.rotate({})).status, 409)
  assert.deepEqual(f.records().map(r => r.action), ['create', 'rotate', 'rotate', 'revoke'])
})

test('HTTP rotation · panne SQLite du journal, aucun secret révélé ou remplacé', async t => {
  const f = await http(t)
  const current = await f.rotate({ grace_seconds: 60 })
  assert.equal(current.status, 200)
  const before = f.records()
  f.core.store.raw.exec(`
    CREATE TEMP TRIGGER refuse_rotation AFTER INSERT ON admin_audit
    WHEN NEW.action = 'rotate'
    BEGIN SELECT RAISE(ABORT, 'journal indisponible'); END;
  `)
  const failed = await f.rotate({})
  assert.equal(failed.status, 500)
  assert.equal(failed.json.error.code, 'internal_error')
  assert.ok(!Object.hasOwn(failed.json, 'token'))
  assert.deepEqual(f.records(), before)
  assert.equal((await f.me(f.token)).status, 200)
  assert.equal((await f.me(current.json.token)).status, 200)
})

test('HTTP rotation · la grâce conserve les limites du droit d’écriture seul', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { token, key } = await createKey(s.base, { scopes: ['notify:write'] })
  const issued = await request(s.base, '/v1/admin/keys/' + key.id + '/rotate', {
    token: ADMIN, method: 'POST', body: { grace_seconds: 60 }
  })
  assert.equal(issued.status, 200)
  for (const credential of [token, issued.json.token]) {
    const me = await request(s.base, '/v1/me', { token: credential })
    assert.equal(me.status, 200)
    assert.equal(me.json.key.id, key.id)
    assert.deepEqual(me.json.key.scopes, ['notify:write'])
    assert.ok(!Object.hasOwn(me.json, 'usage'))
    const usage = await request(s.base, '/v1/usage', { token: credential })
    assert.equal(usage.status, 403)
    assert.equal(usage.json.error.code, 'forbidden_scope')
    for (const result of [me, usage]) {
      assert.ok(![...result.headers.keys()].some(header => header.startsWith('x-quota-')))
    }
  }
})
