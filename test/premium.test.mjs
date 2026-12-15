import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { startServer, request, createKey, clonePlans, ADMIN } from './helpers.mjs'
import { verifyWebhookSignature } from '../src/security.mjs'

test('Market — quotas, 402, changement de plan, en-têtes', async t => {
  const plans = clonePlans()
  plans.plans.free.quota_month = 2
  plans.plans.free.rate_per_minute = 500
  plans.plans.pro.quota_month = 10
  const s = await startServer({ plans })
  t.after(() => s.close())
  const { token, key } = await createKey(s.base, { name: 'free-test', plan: 'free' })

  for (let i = 0; i < 2; i++) {
    const r = await request(s.base, '/v1/notifications', { method: 'POST', token, body: { title: `Écho ${i}` } })
    assert.equal(r.status, 201)
  }
  const blocked = await request(s.base, '/v1/notifications', { method: 'POST', token, body: { title: 'Trop' } })
  assert.equal(blocked.status, 402)
  assert.equal(blocked.json.error.code, 'quota_exceeded')
  assert.equal(blocked.json.error.details.quota, 2)
  assert.equal(blocked.json.error.details.used, 2)

  const usage = await request(s.base, '/v1/usage', { token })
  assert.equal(usage.json.used, 2)
  assert.equal(usage.json.remaining, 0)
  assert.equal(usage.json.limit, 2)
  assert.ok(usage.json.reset_at)

  const upgraded = await request(s.base, `/v1/admin/keys/${key.id}/plan`, { method: 'POST', token: ADMIN, body: { plan: 'pro' } })
  assert.equal(upgraded.status, 200)
  assert.equal(upgraded.json.key.plan, 'pro')
  const after = await request(s.base, '/v1/notifications', { method: 'POST', token, body: { title: 'Après upgrade' } })
  assert.equal(after.status, 201)
  assert.equal(after.headers.get('x-quota-limit'), '10')
  assert.equal(after.headers.get('x-quota-remaining'), '7')

  const badPlan = await request(s.base, `/v1/admin/keys/${key.id}/plan`, { method: 'POST', token: ADMIN, body: { plan: 'pluton' } })
  assert.equal(badPlan.status, 422)
})

test('Market — rate limiting 429 et Retry-After', async t => {
  const plans = clonePlans()
  plans.plans.free.rate_per_minute = 3
  plans.plans.free.quota_month = 100
  const s = await startServer({ plans })
  t.after(() => s.close())
  const { token } = await createKey(s.base, { name: 'rapide', plan: 'free' })
  for (let i = 0; i < 3; i++) {
    const r = await request(s.base, '/v1/me', { token })
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('x-ratelimit-limit'), '3')
  }
  const limited = await request(s.base, '/v1/me', { token })
  assert.equal(limited.status, 429)
  assert.equal(limited.json.error.code, 'rate_limited')
  assert.ok(Number(limited.headers.get('retry-after')) >= 1)
  assert.equal(limited.headers.get('x-ratelimit-remaining'), '0')
})

test('Webhooks — verrou de plan, signature HMAC, livraison, suppression', async t => {
  const s = await startServer({allowLoopbackForTests:true})
  t.after(() => s.close())

  const free = await createKey(s.base, { name: 'free', plan: 'free' })
  const locked = await request(s.base, '/v1/webhooks', { method: 'POST', token: free.token, body: { url: 'https://example.test/hook' } })
  assert.equal(locked.status, 403)
  assert.equal(locked.json.error.code, 'plan_feature_locked')
  assert.equal(locked.json.error.details.required_plan, 'pro')

  const pro = await createKey(s.base, { name: 'pro', plan: 'pro' })
  const received = []
  const receiver = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      received.push({ headers: req.headers, raw: Buffer.concat(chunks).toString('utf8') })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
  })
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve))
  const port = receiver.address().port
  t.after(() => new Promise(resolve => { receiver.closeAllConnections?.(); receiver.close(() => resolve()) }))

  const hook = await request(s.base, '/v1/webhooks', {
    method: 'POST', token: pro.token,
    body: { url: `http://127.0.0.1:${port}/hook`, events: ['notification.created'] }
  })
  assert.equal(hook.status, 201)
  assert.match(hook.json.secret, /^whsec_/)
  assert.match(hook.json.id, /^whk_/)
  const listed = await request(s.base, '/v1/webhooks', { token: pro.token })
  assert.equal(listed.status, 200)
  assert.equal(JSON.stringify(listed.json).includes(hook.json.secret), false)

  const notif = await request(s.base, '/v1/notifications', { method: 'POST', token: pro.token, body: { title: 'Webhook test', source: 'hermes' } })
  assert.equal(notif.status, 201)
  await s.core.whenIdle()
  assert.equal(received.length, 1)
  const event = JSON.parse(received[0].raw)
  assert.equal(event.event, 'notification.created')
  assert.equal(event.notification.id, notif.json.id)
  assert.equal(received[0].headers['x-whisper-event'], 'notification.created')
  const signature = received[0].headers['x-whisper-signature']
  assert.ok(verifyWebhookSignature(signature, hook.json.secret, received[0].raw))
  assert.equal(verifyWebhookSignature(signature, hook.json.secret, received[0].raw + 'x'), false)
  assert.equal(verifyWebhookSignature(signature, 'whsec_wrong', received[0].raw), false)

  const del = await request(s.base, `/v1/webhooks/${hook.json.id}`, { method: 'DELETE', token: pro.token })
  assert.equal(del.status, 200)
  assert.equal(del.json.deleted, true)
  const del2 = await request(s.base, `/v1/webhooks/${hook.json.id}`, { method: 'DELETE', token: pro.token })
  assert.equal(del2.status, 404)

  const badUrl = await request(s.base, '/v1/webhooks', { method: 'POST', token: pro.token, body: { url: 'http://example.com/plain' } })
  assert.equal(badUrl.status, 422)
  const badEvents = await request(s.base, '/v1/webhooks', { method: 'POST', token: pro.token, body: { url: 'https://example.com/hook', events: ['nope'] } })
  assert.equal(badEvents.status, 422)
})

test('SSE — ticket court, usage unique, événement temps réel', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { token } = await createKey(s.base, { name: 'stream', plan: 'pro' })

  const ticket = await request(s.base, '/v1/stream/ticket', { method: 'POST', token })
  assert.equal(ticket.status, 201)
  assert.match(ticket.json.ticket, /^[A-Za-z0-9_-]{20,}$/)
  assert.equal(ticket.json.ttl_s, 60)

  const bad = await request(s.base, '/v1/stream?ticket=nope')
  assert.equal(bad.status, 401)
  assert.equal(bad.json.error.code, 'invalid_ticket')

  const controller = new AbortController()
  const stream = await fetch(`${s.base}/v1/stream?ticket=${encodeURIComponent(ticket.json.ticket)}`, { signal: controller.signal })
  assert.equal(stream.status, 200)
  assert.match(stream.headers.get('content-type'), /text\/event-stream/)
  const reader = stream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const readUntil = async (needle, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs
    while (!buffer.includes(needle)) {
      if (Date.now() > deadline) throw new Error(`SSE timeout waiting for ${needle}; got ${buffer.slice(0, 300)}`)
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
    }
    return buffer
  }
  await readUntil('event: ready')

  const reuse = await request(s.base, `/v1/stream?ticket=${encodeURIComponent(ticket.json.ticket)}`)
  assert.equal(reuse.status, 401)

  const created = await request(s.base, '/v1/notifications', { method: 'POST', token, body: { title: 'Temps réel', level: 'info' } })
  assert.equal(created.status, 201)
  const streamed = await readUntil('event: notification')
  assert.ok(streamed.includes(created.json.id))
  const tail = streamed.slice(streamed.indexOf('event: notification'))
  const match = /data: (\{[^\n]*\})/.exec(tail)
  assert.ok(match, tail.slice(0, 200))
  assert.equal(JSON.parse(match[1]).title, 'Temps réel')
  controller.abort()
  try { await reader.cancel() } catch { /* already aborted */ }
})

test('Admin — émission, liste, révocation et change de plan invalides', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const bad = await request(s.base, '/v1/admin/keys', { method: 'POST', token: ADMIN, body: { name: '', plan: 'pro' } })
  assert.equal(bad.status, 422)
  const badPlan = await request(s.base, '/v1/admin/keys', { method: 'POST', token: ADMIN, body: { name: 'x', plan: 'gold' } })
  assert.equal(badPlan.status, 422)
  const created = await createKey(s.base, { name: 'business-key', plan: 'business' })
  assert.equal(created.key.plan, 'business')
  assert.deepEqual(created.key.scopes.sort(), ['chat', 'notify:read', 'notify:write', 'stream', 'webhooks:write'].sort())
  const revoked = await request(s.base, '/v1/admin/keys/key_inconnu/revoke', { method: 'POST', token: ADMIN })
  assert.equal(revoked.status, 404)
})
