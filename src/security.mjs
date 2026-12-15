import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const HEX64 = /^[0-9a-f]{64}$/i

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function randomId(prefix = '') {
  return prefix + randomUUID().replace(/-/g, '')
}

export function randomToken(bytes = 24) {
  return randomBytes(bytes).toString('base64url')
}

export function generateApiKey() {
  const prefix = randomBytes(5).toString('hex') // 10 hex chars
  const secret = randomToken(28)
  const token = `wsk_${prefix}.${secret}`
  return { token, prefix, hash: sha256Hex(token) }
}

export function generateAdminKey() {
  return `wadm_${randomToken(32)}`
}

export function generateWebhookSecret() {
  return `whsec_${randomToken(28)}`
}

export function parseApiKey(token) {
  if (typeof token !== 'string') return null
  const m = /^wsk_([0-9a-f]{10})\.([A-Za-z0-9_-]{24,})$/.exec(token)
  if (!m) return null
  return { prefix: m[1], token }
}

export function safeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  // Hash both sides so lengths never leak and timingSafeEqual always receives 32 bytes.
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  return timingSafeEqual(ha, hb)
}

export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !HEX64.test(a) || !HEX64.test(b)) return false
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

export function hmacSha256Hex(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest('hex')
}

export function signWebhook(secret, timestamp, rawBody) {
  const v1 = hmacSha256Hex(secret, `${timestamp}.${rawBody}`)
  return `t=${timestamp},v1=${v1}`
}

export function verifyWebhookSignature(signature, secret, rawBody, toleranceSeconds = 300, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof signature !== 'string') return false
  const parts = Object.fromEntries(signature.split(',').map(p => {
    const i = p.indexOf('=')
    return i > 0 ? [p.slice(0, i), p.slice(i + 1)] : [p, '']
  }))
  const t = Number.parseInt(parts.t || '', 10)
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > toleranceSeconds) return false
  if (typeof parts.v1 !== 'string' || !HEX64.test(parts.v1)) return false
  const expected = hmacSha256Hex(secret, `${t}.${rawBody}`)
  return safeEqualHex(parts.v1, expected)
}
