import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '../src/errors.mjs'
import { createTelegramLimiter } from '../src/telegram-limit.mjs'

const req = remoteAddress => ({ socket: { remoteAddress } })
const first = req('192.0.2.1')
const second = req('192.0.2.2')
const third = req('2001:db8::3')

function rejects(limit, request, scope, ceiling, seconds, windowSeconds = 60) {
  assert.throws(() => limit(request), error => {
    assert.ok(error instanceof AppError)
    assert.equal(error.status, 429)
    assert.equal(error.code, 'rate_limited')
    assert.deepEqual(error.headers, { 'retry-after': String(seconds) })
    assert.deepEqual(error.details, { scope, limit: ceiling, window_s: windowSeconds, retry_after: seconds })
    return true
  })
}

test('Telegram — le pair TCP fait foi, les en-têtes sont ignorés et les adresses équivalentes regroupées', () => {
  const limit = createTelegramLimiter({ perAddress: 1, now: () => 0 })
  assert.equal(limit(first), undefined)
  const spoof = { ...first, headers: { 'x-forwarded-for': '192.0.2.9', 'x-real-ip': '192.0.2.8' } }
  rejects(limit, spoof, 'address', 1, 60)
  rejects(limit, req('::ffff:192.0.2.1'), 'address', 1, 60)
  rejects(limit, req('::ffff:c000:201'), 'address', 1, 60)
  limit(third)
  rejects(limit, req('2001:0db8:0:0:0:0:0:3'), 'address', 1, 60)
  limit({ ...second, get headers() { throw new Error('consultation des en-têtes interdite') } })
})

test('Telegram — les pairs inconnus se partagent un seul compartiment', () => {
  const limit = createTelegramLimiter({ perAddress: 1, maxBuckets: 2, now: () => new Date(0) })
  limit({})
  for (const address of [undefined, '', null, 'incorrect', 'x'.repeat(10000)]) {
    rejects(limit, req(address), 'address', 1, 60)
  }
  limit(first)
})

test('Telegram — plafond indépendant par instance et sans consommation globale pour les refus locaux', () => {
  const options = { perAddress: 1, globalLimit: 2, now: () => 15200 }
  const limit = createTelegramLimiter(options)
  limit(first)
  rejects(limit, first, 'address', 1, 45)
  limit(second)
  rejects(limit, third, 'instance', 2, 45)
  const other = createTelegramLimiter(options)
  other(first)
  other(third)
  rejects(other, second, 'instance', 2, 45)
})

test('Telegram — table pleine, pas d’éviction ni de réouverture avant la fenêtre suivante', () => {
  let time = 0
  const limit = createTelegramLimiter({ perAddress: 2, maxBuckets: 2, now: () => time })
  limit(first)
  limit(second)
  for (let n = 3; n <= 40; n++) rejects(limit, req('192.0.2.' + n), 'buckets', 2, 60)
  limit(first)
  rejects(limit, first, 'address', 2, 60)
  time = 59999
  rejects(limit, third, 'buckets', 2, 1)
  time = 60000
  limit(third)
  limit(first)
  rejects(limit, second, 'buckets', 2, 60)
})

test('Telegram — délai arrondi au-dessus, saut et recul de l’horloge sans remise à zéro anticipée', () => {
  let time = 2500
  const limit = createTelegramLimiter({ now: () => time, windowMs: 2500, globalLimit: 1 })
  limit(first)
  rejects(limit, second, 'instance', 1, 3, 2.5)
  time = 2499
  rejects(limit, second, 'instance', 1, 3, 2.5)
  time = 4999
  rejects(limit, second, 'instance', 1, 1, 2.5)
  time = 5000
  limit(second)
  time = 20000
  limit(first)
})

test('Telegram — refus des paramètres ou des valeurs d’horloge invalides', () => {
  for (const key of ['perAddress', 'globalLimit', 'maxBuckets', 'windowMs']) {
    for (const value of [0, -1, 1.5, NaN, Infinity, '5', Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => createTelegramLimiter({ [key]: value }), RangeError)
    }
  }
  assert.throws(() => createTelegramLimiter({ now: 0 }), TypeError)
  for (const now of [() => NaN, () => new Date('invalid'), () => '10', () => -1]) {
    assert.throws(() => createTelegramLimiter({ now })(first), RangeError)
  }
})

test('Telegram — plafonds par défaut par pair, par serveur et par fenêtre de 60 s', () => {
  let time = 0
  const limit = createTelegramLimiter({ now: () => time })
  for (let n = 1; n <= 5; n++) {
    const peer = req('192.0.2.' + n)
    for (let i = 0; i < 120; i++) limit(peer)
    if (n < 5) rejects(limit, peer, 'address', 120, 60)
  }
  rejects(limit, third, 'instance', 600, 60)
  time = 60000
  for (let n = 1; n <= 256; n++) limit(req('2001:db8::' + n.toString(16)))
  rejects(limit, first, 'buckets', 256, 60)
})
