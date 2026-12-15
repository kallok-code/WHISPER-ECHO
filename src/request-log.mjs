import { performance } from 'node:perf_hooks'

// Liste fermée. Une nouvelle route reste « unknown » tant qu’elle n’est pas recensée.
const methods = new Set(['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS', 'PUT'])
const fixed = new Set([
  '/', '/index.html', '/whisper.css', '/whisper.js', '/docs', '/docs.html',
  '/favicon.svg', '/manifest.webmanifest', '/xp.json', '/health', '/ready', '/openapi.json',
  '/v1/plans', '/v1/me', '/v1/usage', '/v1/stats', '/v1/notifications',
  '/v1/notifications/read-all', '/v1/stream/ticket', '/v1/stream', '/v1/chat',
  '/v1/webhooks', '/v1/hooks/telegram', '/v1/admin/keys', '/v1/pilot/pair'
])
const templates = [
  [/^\/v1\/notifications\/[^/]+$/, '/v1/notifications/{id}'],
  [/^\/v1\/ingest\/[^/]+$/, '/v1/ingest/{adapter}'],
  [/^\/v1\/webhooks\/[^/]+$/, '/v1/webhooks/{id}'],
  [/^\/v1\/admin\/keys\/[^/]+\/plan$/, '/v1/admin/keys/{id}/plan'],
  [/^\/v1\/admin\/keys\/[^/]+\/revoke$/, '/v1/admin/keys/{id}/revoke'],
  [/^\/v1\/admin\/keys\/[^/]+\/rotate$/, '/v1/admin/keys/{id}/rotate']
]

function routeFor(url) {
  const path = URL.parse(url, 'http://localhost')?.pathname
  if (!path) return 'unknown'
  if (fixed.has(path)) return path
  return templates.find(([pattern]) => pattern.test(path))?.[1] ?? 'unknown'
}

/** requestId provient du serveur. Le collecteur ne reçoit ni req ni res. */
export function observeRequest(req, res, requestId, sink) {
  if (typeof sink !== 'function') return
  const start = performance.now()
  const method = methods.has(req.method) ? req.method : 'OTHER'
  const route = routeFor(req.url)
  function record(aborted) {
    res.off('finish', finish)
    res.off('close', close)
    const entry = {
      event: 'http_request',
      at: new Date().toISOString(),
      request_id: requestId,
      method,
      route,
      status: aborted && !res.headersSent ? null : res.statusCode,
      duration_ms: Math.round((performance.now() - start) * 1000) / 1000,
      aborted
    }
    try {
      Promise.resolve(sink(entry)).catch(() => {})
    } catch { /* Un collecteur indisponible ne doit pas interrompre le serveur. */ }
  }
  function finish() { record(false) }
  function close() { record(!res.writableFinished) }
  res.once('finish', finish)
  res.once('close', close)
}
