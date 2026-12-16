import { observeRequest } from './request-log.mjs'
import { authorizeRoute } from './permissions.mjs'
import { createTelegramLimiter } from './telegram-limit.mjs'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AppError } from './errors.mjs'
import { VERSION } from './core.mjs'
import { buildOpenApi } from './openapi.mjs'
import { validateChatMessage } from './validate.mjs'
import { safeEqualString } from './security.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_PUBLIC = join(HERE, '..', 'public')

const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/whisper.css', ['whisper.css', 'text/css; charset=utf-8']],
  ['/whisper.js', ['whisper.js', 'text/javascript; charset=utf-8']],
  ['/docs', ['docs.html', 'text/html; charset=utf-8']],
  ['/docs.html', ['docs.html', 'text/html; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/xp.json', ['xp.json', 'application/json; charset=utf-8']]
])

const CSP_HTML = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function securityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('x-frame-options', 'DENY')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('permissions-policy', 'geolocation=(), microphone=(), camera=(), payment=()')
  res.setHeader('cross-origin-resource-policy', 'same-origin')
}

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers
  })
  res.end(body)
}

async function readJson(req, limit = 64 * 1024) {
  const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (ct && ct !== 'application/json') {
    throw new AppError(415, 'unsupported_media_type', 'Content-Type application/json attendu')
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new AppError(413, 'payload_too_large', `Corps limité à ${limit} octets`)
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw.trim()) throw new AppError(400, 'invalid_json', 'Corps JSON vide')
  try { return JSON.parse(raw) } catch { throw new AppError(400, 'invalid_json', 'JSON invalide') }
}

function readToken(req) {
  const auth = req.headers.authorization
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (m) return m[1].trim()
  }
  const key = req.headers['x-api-key']
  if (typeof key === 'string' && key.trim()) return key.trim()
  return null
}

function asAdapterError(error) {
  if (error && error.name === 'AdapterError') {
    return new AppError(422, 'adapter_error', error.message, { field: error.field })
  }
  return error
}

function mayReadUsage(identity) {
  return identity.isAdmin || identity.scopes.has('notify:read')
}

function applyQuotaHeaders(res, usage) {
  if (!usage) return
  if (usage.limit !== null) {
    res.setHeader('x-quota-limit', String(usage.limit))
    res.setHeader('x-quota-used', String(usage.used))
    res.setHeader('x-quota-remaining', String(usage.remaining))
    if (usage.reset_at) res.setHeader('x-quota-reset', usage.reset_at)
  } else {
    res.setHeader('x-quota-unlimited', '1')
  }
}

export function createWhisperServer(core, options = {}) {
  const checkTelegram = createTelegramLimiter(options.telegramLimit)
  const publicDir = options.publicDir || DEFAULT_PUBLIC
  const logger = options.logger || console
  const quiet = options.quiet ?? true
  const extraOrigins = new Set(
    (options.corsOrigins || String(process.env.WHISPER_CORS_ORIGINS || '').split(','))
      .map(s => s.trim()).filter(Boolean)
  )
  let spec = null
  let specGeneratedAt = ''
  let closing = false
  const pendingPosts = new Set()

  function enforceRate(res, identity) {
    const rate = core.checkRate(identity)
    res.setHeader('x-ratelimit-limit', String(rate.limit))
    res.setHeader('x-ratelimit-remaining', String(rate.remaining))
    res.setHeader('x-ratelimit-reset', String(rate.reset))
    if (!rate.ok) {
      throw new AppError(429, 'rate_limited', 'Limite de débit atteinte',
        { limit: rate.limit, window_s: 60, retry_after: rate.retry_after },
        { 'retry-after': String(rate.retry_after) })
    }
  }

  const handler = async (req, res) => {
    const requestId = randomUUID()
    observeRequest(req, res, requestId, options.requestLog)
    res.setHeader('x-request-id', requestId)
    res.setHeader('x-whisper-version', VERSION)
    securityHeaders(res)
    try {
      const host = req.headers.host || '127.0.0.1'
      const origin = req.headers.origin
      if (options.pairing) {
        const self = '127.0.0.1:' + req.socket.localPort
        if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== self ||
            (origin && origin !== 'http://' + self)) {
          throw new AppError(403,'local_only','Origine locale requise')
        }
      }
      let corsAllowed = false
      if (origin) {
        const selfOrigin = `http://${host}`
        const selfTls = `https://${host}`
        corsAllowed = origin === selfOrigin || origin === selfTls || extraOrigins.has(origin)
        if (corsAllowed) {
          res.setHeader('access-control-allow-origin', origin)
          res.setHeader('vary', 'Origin')
          res.setHeader('access-control-allow-methods', 'GET,POST,PATCH,DELETE,OPTIONS')
          res.setHeader('access-control-allow-headers', 'Authorization,Content-Type,Idempotency-Key,X-API-Key,X-Telegram-Bot-Api-Secret-Token')
        }
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(corsAllowed ? 204 : 403, corsAllowed ? {} : { 'content-type': 'application/json; charset=utf-8' })
        if (corsAllowed) res.end(); else res.end(JSON.stringify({ error: { code: 'cors_denied', message: 'Origine non autorisée', request_id: requestId } }))
        return
      }
      const url = new URL(req.url, 'http://localhost')
      const pathname = url.pathname
      const method = req.method || 'GET'
      if (options.pairing) {
        const self = '127.0.0.1:' + req.socket.localPort
        if (pathname === '/v1/pilot/pair' && method === 'POST') {
          if (origin !== 'http://' + self || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
            throw new AppError(403,'local_only','Connexion locale requise')
          }
          const body = await readJson(req, 128)
          return sendJson(res, 200, options.pairing.redeem(body?.code))
        }
      }

      // ------------------------------------------------------------- static
      if ((method === 'GET' || method === 'HEAD') && STATIC.has(pathname)) {
        const [file, type] = STATIC.get(pathname)
        try {
          const content = await readFile(join(publicDir, file))
          const headers = { 'content-type': type, 'cache-control': 'no-cache' }
          if (type.startsWith('text/html')) headers['content-security-policy'] = CSP_HTML
          res.writeHead(200, headers)
          res.end(method === 'HEAD' ? undefined : content)
        } catch {
          throw new AppError(404, 'not_found', 'Ressource introuvable')
        }
        return
      }

      // ------------------------------------------------------------- public
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          status: 'ok', service: 'whisper-echo', version: VERSION,
          time: new Date().toISOString(), uptime_s: Math.round(process.uptime())
        })
      }
      if (method === 'GET' && pathname === '/ready') {
        const ready = core.store.ping()
        const modules = core.modules.list()
        return sendJson(res, 200, {
          status: ready ? 'ready' : 'degraded', db: ready ? 'ok' : 'error',
          modules: modules.length, module_names: modules.map(m => m.name), version: VERSION
        })
      }
      if (method === 'GET' && pathname === '/openapi.json') {
        if (!spec) {
          spec = buildOpenApi(core.plans, core.modules.list())
          specGeneratedAt = new Date().toISOString()
        }
        return sendJson(res, 200, { ...spec, 'x-generated-at': specGeneratedAt })
      }
      if (method === 'GET' && pathname === '/v1/plans') {
        return sendJson(res, 200, core.publicCatalog())
      }

      // ------------------------------------------------------ telegram hook
      if (method === 'POST' && pathname === '/v1/hooks/telegram') {
        return await handleTelegram(req, res, requestId)
      }

      // ---------------------------------------------------------- SSE stream
      if (method === 'GET' && pathname === '/v1/stream') {
        return handleStream(req, res, url, requestId)
      }

      if (!pathname.startsWith('/v1/')) throw new AppError(404, 'not_found', 'Route inconnue')

      // --------------------------------------------------------------- auth
      const token = readToken(req)
      if (!token) {
        throw new AppError(401, 'missing_key', 'Clé API requise (Authorization: Bearer … ou X-API-Key)',
          undefined, { 'www-authenticate': 'Bearer' })
      }
      const resolved = core.resolveIdentity(token)
      if (!resolved.identity) {
        throw new AppError(401, resolved.error === 'key_revoked' ? 'key_revoked' : 'invalid_key',
          resolved.error === 'key_revoked' ? 'Clé révoquée' : 'Clé API invalide',
          undefined, { 'www-authenticate': 'Bearer' })
      }
      const identity = resolved.identity
      enforceRate(res, identity)
      const parts = pathname.split('/').filter(Boolean) // ['v1', ...rest]
      const rest = parts.slice(1)
      authorizeRoute(identity, method, rest)
      const creating = method === 'POST' && rest.length === 1 && rest[0] === 'notifications'
      const ingest = method === 'POST' && rest.length === 2 && rest[0] === 'ingest'
      if (creating || ingest) {
        let record
        if (ingest) {
          try { record = await core.modules.adapter(rest[1]) }
          catch (error) { throw new AppError(404, 'unknown_adapter', error.message) }
        }
        let body = await readJson(req)
        if (ingest) {
          try { body = record.module.normalize(body) }
          catch (error) { throw asAdapterError(error) }
        }
        if (closing) throw new AppError(503, 'closing', 'Arrêt en cours')
        const idem = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null
        const post = core.queueNotification(identity, body, { idempotencyKey: idem })
        pendingPosts.add(post)
        let outcome
        try { outcome = await post } finally { pendingPosts.delete(post) }
        const { result } = outcome
        const headers = {}
        if (result.replayed) headers['idempotent-replayed'] = 'true'
        if (result.status === 201) headers.location = `/v1/notifications/${result.notification.id}`
        applyQuotaHeaders(res, outcome.usage)
        return sendJson(res, result.status, result.notification, headers)
      }
      const usage = mayReadUsage(identity) ? core.usageFor(identity) : null
      applyQuotaHeaders(res, usage)

      // ------------------------------------------------------------- /v1/me
      if (method === 'GET' && rest.length === 1 && rest[0] === 'me') {
        return sendJson(res, 200, {
          key: {
            id: identity.id, name: identity.name, prefix: identity.prefix,
            plan: identity.planId, scopes: [...identity.scopes],
            is_admin: identity.isAdmin, created_at: identity.created_at ?? null
          },
          plan: { id: identity.planId, ...core.plans.plans[identity.planId] },
          ...(usage ? { usage } : {})
        })
      }
      if (method === 'GET' && rest.length === 1 && rest[0] === 'usage') {
        return sendJson(res, 200, usage)
      }
      if (method === 'GET' && rest.length === 1 && rest[0] === 'stats') {
        return sendJson(res, 200, core.stats(identity))
      }

      // ------------------------------------------------------ notifications
      if (rest[0] === 'notifications') {
        if (rest.length === 1 && method === 'GET') {
          const q = Object.fromEntries(url.searchParams.entries())
          const page = core.listNotifications(identity, q)
          return sendJson(res, 200, { ...page, count: page.items.length })
        }
        if (rest.length === 2 && rest[1] === 'read-all' && method === 'POST') {
          return sendJson(res, 200, core.readAll(identity))
        }
        if (rest.length === 2) {
          const id = decodeURIComponent(rest[1])
          if (method === 'GET') return sendJson(res, 200, core.getNotification(identity, id))
          if (method === 'PATCH') {
            const body = await readJson(req)
            return sendJson(res, 200, core.updateNotification(identity, id, body))
          }
          if (method === 'DELETE') {
            return sendJson(res, 200, core.updateNotification(identity, id, { dismissed: true }))
          }
          throw new AppError(405, 'method_not_allowed', 'Méthode non autorisée')
        }
        throw new AppError(404, 'not_found', 'Route notifications inconnue')
      }

      // -------------------------------------------------------- stream ticket
      if (method === 'POST' && rest.length === 2 && rest[0] === 'stream' && rest[1] === 'ticket') {
        return sendJson(res, 201, core.issueStreamTicket(identity))
      }

      // ---------------------------------------------------------------- chat
      if (method === 'POST' && rest.length === 1 && rest[0] === 'chat') {
        const body = await readJson(req)
        const { message } = validateChatMessage(body)
        const result = await core.chat(identity, message)
        return sendJson(res, 200, result)
      }

      // ------------------------------------------------------------ webhooks
      if (rest[0] === 'webhooks') {
        if (rest.length === 1 && method === 'GET') {
          return sendJson(res, 200, core.listWebhooks(identity))
        }
        if (rest.length === 1 && method === 'POST') {
          const body = await readJson(req)
          const webhook = core.createWebhook(identity, body)
          return sendJson(res, 201, webhook)
        }
        if (rest.length === 2 && method === 'DELETE') {
          return sendJson(res, 200, core.deleteWebhook(identity, decodeURIComponent(rest[1])))
        }
        throw new AppError(405, 'method_not_allowed', 'Méthode non autorisée')
      }

      // --------------------------------------------------------------- admin
      if (rest[0] === 'admin') {
        if (!identity.isAdmin) throw new AppError(403, 'admin_required', 'Clé administrateur requise')
        if (rest.length === 2 && rest[1] === 'keys' && method === 'GET') {
          return sendJson(res, 200, { keys: core.listKeys() })
        }
        if (rest.length === 2 && rest[1] === 'keys' && method === 'POST') {
          const body = await readJson(req)
          return sendJson(res, 201, core.createKey(body, requestId))
        }
        if (rest.length === 4 && rest[1] === 'keys' && rest[3] === 'rotate' && method === 'POST') {
          const body = await readJson(req)
          if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'grace_seconds')) {
            throw new AppError(422, 'validation_error', 'Seul grace_seconds est accepté')
          }
          res.setHeader('cache-control', 'no-store')
          return sendJson(res, 200, core.rotateKey(decodeURIComponent(rest[2]), body.grace_seconds, requestId))
        }
        if (rest.length === 4 && rest[1] === 'keys' && rest[3] === 'revoke' && method === 'POST') {
          return sendJson(res, 200, { key: core.revokeKey(decodeURIComponent(rest[2]), requestId) })
        }
        if (rest.length === 4 && rest[1] === 'keys' && rest[3] === 'plan' && method === 'POST') {
          const body = await readJson(req)
          if (typeof body?.plan !== 'string') throw new AppError(422, 'validation_error', 'plan requis', [{ field: 'plan', issue: 'chaîne requise' }])
          return sendJson(res, 200, { key: core.changePlan(decodeURIComponent(rest[2]), body.plan, requestId) })
        }
        throw new AppError(404, 'not_found', 'Route admin inconnue')
      }

      throw new AppError(404, 'not_found', 'Route inconnue')
    } catch (error) {
      if (res.headersSent) {
        try { res.end() } catch { /* ignore */ }
        return
      }
      let err = error
      if (err && err.name === 'ModuleError') err = new AppError(500, 'module_error', err.message)
      if (err instanceof AppError) {
        for (const [k, v] of Object.entries(err.headers || {})) {
          try { res.setHeader(k, v) } catch { /* ignore */ }
        }
        return sendJson(res, err.status, {
          error: {
            code: err.code, message: err.message, request_id: requestId,
            ...(err.details !== undefined ? { details: err.details } : {})
          }
        })
      }
      if (!quiet) logger.error('[whisper-echo]', requestId, error)
      return sendJson(res, 500, { error: { code: 'internal_error', message: 'Erreur interne', request_id: requestId } })
    }
  }

  async function handleTelegram(req, res, requestId) {
    checkTelegram(req)
    const secret = options.telegramSecret ?? process.env.WHISPER_TELEGRAM_SECRET
    const rawKey = options.telegramKey ?? process.env.WHISPER_TELEGRAM_KEY
    if (!secret || !rawKey) {
      throw new AppError(503, 'telegram_not_configured', 'WHISPER_TELEGRAM_SECRET et WHISPER_TELEGRAM_KEY requis')
    }
    const given = req.headers['x-telegram-bot-api-secret-token']
    if (typeof given !== 'string' || !safeEqualString(given, secret)) {
      throw new AppError(401, 'invalid_telegram_secret', 'En-tête X-Telegram-Bot-Api-Secret-Token invalide')
    }
    const resolved = core.resolveIdentity(rawKey)
    if (!resolved.identity) throw new AppError(503, 'telegram_key_invalid', 'WHISPER_TELEGRAM_KEY ne résout pas une clé active')
    const identity = resolved.identity
    if (!identity.isAdmin && !identity.scopes.has('notify:write')) {
      throw new AppError(503, 'telegram_key_scope', 'La clé Telegram doit porter le scope notify:write')
    }
    enforceRate(res, identity)
    const body = await readJson(req, 128 * 1024)
    let record
    try { record = await core.modules.adapter('telegram') }
    catch (error) { throw new AppError(503, 'module_unavailable', error.message) }
    let normalized
    try { normalized = record.module.normalize(body) }
    catch (error) {
      return sendJson(res, 200, { ok: true, ignored: true, reason: error.message, request_id: requestId })
    }
    const idem = Number.isInteger(body?.update_id) ? `tg:${body.update_id}` : null
    const result = core.createNotification(identity, normalized, { idempotencyKey: idem })
    return sendJson(res, 200, { ok: true, id: result.notification.id, replayed: result.replayed, request_id: requestId })
  }

  function handleStream(req, res, url, requestId) {
    const ticket = url.searchParams.get('ticket')
    const ticketIdentity = core.consumeStreamTicket(ticket)
    if (!ticketIdentity) throw new AppError(401, 'invalid_ticket', 'Ticket de flux invalide ou expiré')
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-request-id': requestId
    })
    const unsubscribe = core.subscribe(res, ticketIdentity)
    const ping = setInterval(() => {
      try { res.write(': ping\n\n') } catch { /* ignore */ }
    }, 15_000)
    ping.unref?.()
    const cleanup = () => { clearInterval(ping); unsubscribe() }
    req.on('close', cleanup)
    res.on('error', cleanup)
  }

  const server = http.createServer(handler)
  server.on('clientError', (err, socket) => {
    try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n') } catch { /* ignore */ }
  })

  async function listen(port = 0, host = '127.0.0.1') {
    await new Promise((resolve, rejectCheck) => {
      const onError = error => { server.off('listening', onListening); rejectCheck(error) }
      const onListening = () => { server.off('error', onError); resolve() }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, host)
    })
    return server.address()
  }

  async function close() {
    closing = true
    const stopped = new Promise(resolve => server.close(() => resolve()))
    // Fermer d'abord l'écoute. Laisser les réponses déjà en file sortir après COMMIT.
    if (pendingPosts.size) {
      await Promise.allSettled(pendingPosts)
      await new Promise(resolve => setImmediate(resolve))
    }
    try { server.closeAllConnections?.() } catch { /* ignore */ }
    await stopped
  }

  return { server, listen, close, handler }
}
