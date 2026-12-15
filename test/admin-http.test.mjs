// HTTP sur boucle locale et base SQLite en mémoire. Le journal est lu hors HTTP.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { ADMIN, request, startServer } from './helpers.mjs'

async function setup(t) {
  const server = await startServer()
  t.after(() => server.close())
  const { store } = server.core
  const clientId = randomUUID()
  const observed = new Set()
  async function post(suffix, body, expected, token = ADMIN) {
    const response = await request(server.base, '/v1/admin/keys' + suffix, {
      method: 'POST', token, body, headers: { 'x-request-id': clientId }
    })
    assert.equal(response.status, expected)
    const id = response.headers.get('x-request-id')
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.notEqual(id, clientId)
    assert.ok(!observed.has(id))
    observed.add(id)
    if (expected >= 400) assert.equal(response.json.error.request_id, id)
    return {id, ...response.json}
  }
  const entries = () => store.all('SELECT * FROM admin_audit ORDER BY id')
  return {post, entries, store, base:server.base}
}

test('HTTP admin — chaque modification porte le même identifiant côté réponse et journal local', async t => {
  const {post, entries, base} = await setup(t)
  const created = await post('', {name:'client-fictif', plan:'pro'}, 201)
  const key = created.key.id
  const changed = await post('/' + key + '/plan', {plan:'business'}, 200)
  const revoked = await post('/' + key + '/revoke', undefined, 200)
  assert.equal(changed.key.plan, 'business')
  assert.equal(revoked.key.status, 'revoked')
  assert.deepEqual(entries().map(r => [r.key_id, r.action, r.request_id, r.before_value, r.after_value]), [
    [key, 'create', created.id, null, 'pro'],
    [key, 'plan', changed.id, 'pro', 'business'],
    [key, 'revoke', revoked.id, 'active', 'revoked']
  ])
  const encoded = JSON.stringify(entries())
  for (const excluded of [ADMIN, created.token, created.key.name]) assert.ok(!encoded.includes(excluded))
  assert.equal((await request(base, '/v1/admin/audit', {token:ADMIN})).status, 404)
})

test('HTTP admin — les refus, les entrées invalides et la révocation répétée ne changent pas le journal', async t => {
  const {post, entries} = await setup(t)
  const created = await post('', {name:'test', plan:'free'}, 201)
  const prefix = '/' + created.key.id
  await post(prefix + '/plan', {plan:'premium'}, 403, created.token)
  await post(prefix + '/plan', {plan:'inconnu'}, 422)
  await post('/inconnue/revoke', undefined, 404)
  await post('', {name:'test', plan:'inconnu'}, 422)
  assert.deepEqual(entries().map(r => r.request_id), [created.id])
  const revoked = await post(prefix + '/revoke', undefined, 200)
  await post(prefix + '/revoke', undefined, 200)
  assert.deepEqual(entries().map(r => r.request_id), [created.id, revoked.id])
})

test('HTTP admin — une panne du journal annule création, changement de plan et révocation', async t => {
  const {post, entries, store, base} = await setup(t)
  const created = await post('', {name:'test', plan:'pro'}, 201)
  const prefix = '/' + created.key.id
  const keys = () => store.all('SELECT id, plan, status, revoked_at FROM api_keys ORDER BY id')
  const before = keys()
  store.raw.exec(`
    CREATE TEMP TRIGGER audit_failure AFTER INSERT ON admin_audit
    BEGIN SELECT RAISE(ABORT, 'panne de test'); END;
  `)
  for (const [path, body] of [
    ['', {name:'jamais-enregistree', plan:'premium'}],
    [prefix + '/plan', {plan:'free'}],
    [prefix + '/revoke', undefined]
  ]) {
    const denied = await post(path, body, 500)
    assert.equal(denied.error.code, 'internal_error')
    assert.ok(!denied.token)
    assert.deepEqual(keys(), before)
    assert.deepEqual(entries().map(r => r.request_id), [created.id])
  }
  assert.equal((await request(base, '/v1/me', {token:created.token})).status, 200)
  store.raw.exec('DROP TRIGGER audit_failure')
  const recovered = await post(prefix + '/plan', {plan:'free'}, 200)
  assert.deepEqual(entries().map(r => r.request_id), [created.id, recovered.id])
})
