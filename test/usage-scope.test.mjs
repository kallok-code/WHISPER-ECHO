import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN, clonePlans, createKey, request, startServer } from './helpers.mjs'

async function fixture(t) {
  const plans = clonePlans()
  plans.plans.free.quota_month = 1
  const s = await startServer({ plans })
  t.after(() => s.close())
  return s
}

function withoutQuota(result) {
  const names = [...result.headers.keys()].filter(header => header.startsWith('x-quota-'))
  assert.deepEqual(names, [], 'La réponse expose un en-tête de consommation')
  assert.ok(result.headers.has('x-ratelimit-limit'))
  assert.ok(result.headers.has('x-ratelimit-remaining'))
  assert.ok(result.headers.has('x-ratelimit-reset'))
  assert.ok(!Object.hasOwn(result.json, 'usage'))
}

test('Usage · identité conservée et consommation privée sans notify:read', async t => {
  const s = await fixture(t)
  const { token, key } = await createKey(s.base, { scopes: ['notify:write'] })
  const me = await request(s.base, '/v1/me', { token })
  assert.equal(me.status, 200)
  assert.equal(me.json.key.id, key.id)
  assert.deepEqual(me.json.key.scopes, ['notify:write'])
  withoutQuota(me)
  for (const auth of [{ token }, { headers: { 'X-API-Key': token } }]) {
    const denied = await request(s.base, '/v1/usage', auth)
    assert.equal(denied.status, 403)
    assert.equal(denied.json.error.code, 'forbidden_scope')
    withoutQuota(denied)
  }
})

for (const [route, body] of [
  ['notifications', { title: 'Essai' }],
  ['ingest/hermes', { message: 'Essai' }],
  ['chat', { message: '/echo Essai' }]
]) {
  test('Usage · écritures et plafond sans divulgation sur /v1/' + route, async t => {
    const s = await fixture(t)
    const scopes = route === 'chat' ? ['notify:write', 'chat'] : ['notify:write']
    const { token, key } = await createKey(s.base, { scopes })
    const post = headers => request(s.base, '/v1/' + route, { token, method: 'POST', body, headers })
    const headers = route === 'chat' ? {} : { 'Idempotency-Key': 'essai' }
    const created = await post(headers)
    assert.equal(created.status, route === 'chat' ? 200 : 201)
    withoutQuota(created)
    if (route !== 'chat') {
      const replay = await post(headers)
      assert.equal(replay.status, 200)
      assert.deepEqual(replay.json, { id: created.json.id })
      withoutQuota(replay)
    } else {
      const status = await request(s.base, '/v1/chat', { token, method: 'POST', body: { message: '/status' } })
      assert.equal(status.status, 403)
      assert.equal(status.json.error.code, 'forbidden_scope')
      withoutQuota(status)
    }
    const blocked = await post({})
    assert.equal(blocked.status, 402)
    assert.equal(blocked.json.error.code, 'quota_exceeded')
    assert.ok(!Object.hasOwn(blocked.json.error, 'details'))
    assert.doesNotMatch(blocked.json.error.message, /\bfree\b|\d/)
    withoutQuota(blocked)
    assert.equal(s.core.store.get('SELECT SUM(count) AS used FROM usage WHERE key_id = ?', [key.id]).used, 1)
  })
}

test('Usage · compteurs pour la lecture et accès illimité de l’administration', async t => {
  const s = await fixture(t)
  const { token } = await createKey(s.base, { scopes: ['notify:read'] })
  const me = await request(s.base, '/v1/me', { token })
  const usage = await request(s.base, '/v1/usage', { token })
  assert.equal(usage.status, 200)
  assert.deepEqual(me.json.usage, usage.json)
  for (const result of [me, usage]) {
    assert.equal(result.headers.get('x-quota-used'), '0')
    assert.equal(result.headers.get('x-quota-limit'), '1')
    assert.equal(result.headers.get('x-quota-remaining'), '1')
    assert.equal(result.headers.get('x-quota-reset'), usage.json.reset_at)
  }
  const admin = await request(s.base, '/v1/usage', { token: ADMIN })
  assert.equal(admin.status, 200)
  assert.equal(admin.json.unlimited, true)
  assert.equal(admin.headers.get('x-quota-unlimited'), '1')
})
