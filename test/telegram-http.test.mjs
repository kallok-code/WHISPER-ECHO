import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createCore } from '../src/core.mjs'
import { createWhisperServer } from '../src/server.mjs'
import { clonePlans, request } from './helpers.mjs'

// Deux horloges synchronisées et un port éphémère. Aucune connexion à Telegram.
async function fixture(t, { perAddress = 20, keyLimit = 2 } = {}) {
  let ms = Date.UTC(2026, 11, 15, 12, 0, 15)
  const plans = clonePlans()
  plans.plans.free.rate_per_minute = keyLimit
  const core = createCore({ dbPath: ':memory:', plans, now: () => new Date(ms) })
  const { token } = core.createKey({ name: 'telegram-http', plan: 'free' })
  const secret = randomUUID()
  const app = createWhisperServer(core, {
    quiet: true, telegramSecret: secret, telegramKey: token,
    telegramLimit: { perAddress, now: () => ms }
  })
  t.after(async () => { await app.close(); core.close() })
  const { port } = await app.listen(0, '127.0.0.1')
  const base = 'http://127.0.0.1:' + port
  const hook = (id, valid = true) => request(base, '/v1/hooks/telegram', {
    method: 'POST',
    headers: {
      'x-telegram-bot-api-secret-token': valid ? secret : 'synthetic-invalid',
      'x-forwarded-for': '192.0.2.' + id
    },
    body: { update_id: id, message: { message_id: id, text: 'Notification de test' } }
  })
  const identity = core.resolveIdentity(token).identity
  return {
    hook,
    me: () => request(base, '/v1/me', { token }),
    usage: () => core.usageFor(identity).used,
    nextMinute() { ms += 60000 }
  }
}

function limited(response) {
  assert.equal(response.status, 429)
  assert.equal(response.json.error.code, 'rate_limited')
  assert.equal(response.headers.get('retry-after'), '45')
  assert.equal(response.json.error.details.retry_after, 45)
}

test('Telegram HTTP — la limite du pair précède le secret, même si le mandataire annoncé change', async t => {
  const s = await fixture(t, { perAddress: 1 })
  const invalid = await s.hook(1, false)
  assert.equal(invalid.status, 401)
  assert.equal(invalid.json.error.code, 'invalid_telegram_secret')
  const refused = await s.hook(2, false)
  limited(refused)
  assert.equal(refused.json.error.details.scope, 'address')
  limited(await s.hook(3))
  assert.equal(s.usage(), 0)
  s.nextMinute()
  assert.equal((await s.hook(4)).status, 200)
  assert.equal(s.usage(), 1)
})

test('Telegram HTTP — seul le webhook authentifié consomme le débit de sa clé, partagé avec l’API', async t => {
  const s = await fixture(t)
  assert.equal((await s.hook(1, false)).status, 401)
  assert.equal((await s.hook(2)).status, 200)
  const me = await s.me()
  assert.equal(me.status, 200)
  assert.equal(me.headers.get('x-ratelimit-remaining'), '0')
  limited(await s.hook(3))
  limited(await s.me())
  assert.equal(s.usage(), 1)
  s.nextMinute()
  assert.equal((await s.hook(3)).status, 200)
  assert.equal(s.usage(), 2)
})

test('Telegram HTTP — un rejeu authentifié prend du débit sans doubler le quota mensuel', async t => {
  const s = await fixture(t)
  const first = await s.hook(1)
  const replay = await s.hook(1)
  assert.equal(first.status, 200)
  assert.equal(replay.status, 200)
  assert.equal(replay.json.replayed, true)
  assert.equal(replay.json.id, first.json.id)
  limited(await s.hook(2))
  assert.equal(s.usage(), 1)
})
