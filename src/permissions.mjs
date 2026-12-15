import { AppError } from './errors.mjs'

export function requireScopes(identity, ...scopes) {
  if (identity.isAdmin === true) return
  for (const scope of scopes) {
    if (!identity.scopes.has(scope)) {
      throw new AppError(403, 'forbidden_scope', 'Droit requis : ' + scope)
    }
  }
}

const read = ['notify:read']
const write = ['notify:write']
const modify = [...write, ...read]
const hooks = ['webhooks:write']
const admin = Symbol('admin')

// Après authentification. Un tableau vide accepte toute clé active.
// Les routes publiques, le récepteur Telegram et GET /stream ont leur propre entrée.
// La dernière colonne conserve les réponses 405 des routes qui les prévoyaient.
const routes = [
  ['me', { GET: [] }],
  ['usage', { GET: read }],
  ['stats', { GET: read }],
  ['notifications', { GET: read, POST: write }],
  ['notifications/read-all', { POST: modify }],
  ['notifications/:id', { GET: read, PATCH: modify, DELETE: modify }, 405],
  ['ingest/:adapter', { POST: write }],
  ['stream/ticket', { POST: [...read, 'stream'] }],
  ['chat', { POST: ['chat'] }],
  ['webhooks', { GET: hooks, POST: hooks }, 405],
  ['webhooks/:id', { DELETE: hooks }, 405],
  ['admin/keys', { GET: admin, POST: admin }],
  ['admin/keys/:id/rotate', { POST: admin }],
  ['admin/keys/:id/plan', { POST: admin }],
  ['admin/keys/:id/revoke', { POST: admin }]
].map(([path, methods, fallback]) => ({ parts: path.split('/'), methods, fallback }))

export function authorizeRoute(identity, method, rest) {
  for (const { parts, methods, fallback } of routes) {
    if (parts.length !== rest.length) continue
    if (!parts.every((part, i) => part.startsWith(':') ? Boolean(rest[i]) : part === rest[i])) continue
    if (!Object.hasOwn(methods, method)) {
      if (fallback === 405) throw new AppError(405, 'method_not_allowed', 'Méthode non autorisée')
      continue
    }
    const required = methods[method]
    if (required === admin) {
      if (identity.isAdmin !== true) throw new AppError(403, 'admin_required', 'Clé administrateur requise')
      return
    }
    return requireScopes(identity, ...required)
  }
  throw new AppError(404, 'not_found', 'Route inconnue')
}
