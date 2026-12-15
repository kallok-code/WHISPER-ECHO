import { ValidationError } from './errors.mjs'
import { ALL_SCOPES } from './plans.mjs'

export const LEVELS = ['info', 'success', 'warning', 'critical']
export const SOURCE_RE = /^[a-z][a-z0-9_-]{0,31}$/
export const WEBHOOK_EVENTS = ['notification.created', 'notification.read', 'notification.dismissed', '*']

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)

function push(list, field, issue) { list.push({ field, issue }) }

function cleanTags(value, maxTags, errors, field = 'tags') {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) { push(errors, field, 'array attendu'); return [] }
  const out = []
  for (const raw of value) {
    if (typeof raw !== 'string') { push(errors, field, 'chaque tag doit être une chaîne'); continue }
    const tag = raw.trim()
    if (!tag || tag.length > 32) { push(errors, field, 'tag vide ou > 32 caractères'); continue }
    if (!out.includes(tag)) out.push(tag)
  }
  if (out.length > maxTags) push(errors, field, `maximum ${maxTags} tags pour ce plan`)
  return out
}

function isoOrNull(value, field, errors) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') { push(errors, field, 'date ISO attendue'); return null }
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) { push(errors, field, 'date ISO invalide'); return null }
  return new Date(ms).toISOString()
}

function validDeepLink(value, errors) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > 2048) { push(errors, 'deep_link', 'URL ≤ 2048 caractères attendue'); return null }
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) { push(errors, 'deep_link', 'http(s) uniquement'); return null }
    return url.toString()
  } catch {
    push(errors, 'deep_link', 'URL invalide')
    return null
  }
}

export function validateNotification(input, { plan, now = new Date() } = {}) {
  const errors = []
  if (!isPlainObject(input)) throw new ValidationError([{ field: 'body', issue: 'objet JSON attendu' }])
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) push(errors, 'title', 'titre requis')
  if (title.length > 120) push(errors, 'title', '≤ 120 caractères')
  let body = input.body ?? ''
  if (typeof body !== 'string') { push(errors, 'body', 'chaîne attendue'); body = '' }
  if (body.length > 4000) push(errors, 'body', '≤ 4000 caractères')
  const source = input.source === undefined || input.source === null ? 'api' : String(input.source)
  if (!SOURCE_RE.test(source)) push(errors, 'source', 'identifiant de source invalide (a-z0-9_- max 32)')
  const level = input.level === undefined || input.level === null ? 'info' : String(input.level)
  if (!LEVELS.includes(level)) push(errors, 'level', `valeurs: ${LEVELS.join(', ')}`)
  let priority = input.priority === undefined || input.priority === null ? 5 : Number(input.priority)
  if (!Number.isInteger(priority) || priority < 1 || priority > 9) { push(errors, 'priority', 'entier 1..9'); priority = 5 }
  const tags = cleanTags(input.tags, plan?.max_tags ?? 10, errors)
  let data = input.data === undefined || input.data === null ? {} : input.data
  if (!isPlainObject(data)) { push(errors, 'data', 'objet JSON attendu'); data = {} }
  else {
    try {
      const serialized = JSON.stringify(data)
      if (Buffer.byteLength(serialized, 'utf8') > 16 * 1024) push(errors, 'data', '≤ 16 Ko sérialisé')
      data = JSON.parse(serialized)
    } catch {
      push(errors, 'data', 'non sérialisable en JSON')
      data = {}
    }
  }
  const deep_link = validDeepLink(input.deep_link, errors)
  let expires_at = isoOrNull(input.expires_at, 'expires_at', errors)
  if (expires_at) {
    const ms = Date.parse(expires_at)
    if (ms <= now.getTime()) { push(errors, 'expires_at', 'doit être dans le futur'); expires_at = null }
    else if (plan) {
      const cap = now.getTime() + plan.retention_days * 86_400_000
      if (ms > cap) { push(errors, 'expires_at', `≤ rétention du plan (${plan.retention_days} jours)`); expires_at = null }
    }
  } else if (plan) {
    expires_at = new Date(now.getTime() + plan.retention_days * 86_400_000).toISOString()
  }
  if (errors.length) throw new ValidationError(errors)
  return { title, body, source, level, priority, deep_link, tags, data, expires_at }
}

export function validateNotificationPatch(input) {
  const errors = []
  if (!isPlainObject(input)) throw new ValidationError([{ field: 'body', issue: 'objet JSON attendu' }])
  const out = {}
  for (const field of ['read', 'dismissed']) {
    if (input[field] !== undefined) {
      if (typeof input[field] !== 'boolean') push(errors, field, 'booléen attendu')
      else out[field] = input[field]
    }
  }
  if (!('read' in out) && !('dismissed' in out)) push(errors, 'body', 'champ read ou dismissed requis')
  if (errors.length) throw new ValidationError(errors)
  return out
}

export function validateKeyCreate(input, planIds) {
  const errors = []
  if (!isPlainObject(input)) throw new ValidationError([{ field: 'body', issue: 'objet JSON attendu' }])
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 60) push(errors, 'name', 'nom 1..60 caractères requis')
  const plan = typeof input.plan === 'string' ? input.plan : 'free'
  if (!planIds.includes(plan)) push(errors, 'plan', `plans: ${planIds.join(', ')}`)
  let scopes = input.scopes === undefined ? [...ALL_SCOPES] : input.scopes
  if (!Array.isArray(scopes) || !scopes.length || scopes.some(s => !ALL_SCOPES.includes(s))) {
    push(errors, 'scopes', `sous-ensemble de ${ALL_SCOPES.join(', ')}`)
    scopes = [...ALL_SCOPES]
  }
  if (errors.length) throw new ValidationError(errors)
  return { name, plan, scopes: [...new Set(scopes)] }
}

export function validateWebhookCreate(input) {
  const errors = []
  if (!isPlainObject(input)) throw new ValidationError([{ field: 'body', issue: 'objet JSON attendu' }])
  let url = null
  if (typeof input.url !== 'string' || !input.url.trim()) push(errors, 'url', 'URL requise')
  else {
    try {
      const parsed = new URL(input.url)
      const local = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)
      if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && local))) {
        push(errors, 'url', 'https requis (http accepté uniquement sur localhost)')
      }
      if (parsed.username || parsed.password) push(errors, 'url', 'identifiants interdits dans l’URL')
      url = parsed.toString()
    } catch { push(errors, 'url', 'URL invalide') }
  }
  let events = input.events === undefined ? ['notification.created'] : input.events
  if (!Array.isArray(events) || !events.length || events.some(e => !WEBHOOK_EVENTS.includes(e))) {
    push(errors, 'events', `valeurs: ${WEBHOOK_EVENTS.join(', ')}`)
    events = ['notification.created']
  }
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 120) : ''
  if (errors.length) throw new ValidationError(errors)
  return { url, events: [...new Set(events)], description }
}

export function validateChatMessage(input) {
  const errors = []
  if (!isPlainObject(input)) throw new ValidationError([{ field: 'body', issue: 'objet JSON attendu' }])
  const message = typeof input.message === 'string' ? input.message.trim() : ''
  if (!message) push(errors, 'message', 'message requis')
  if (message.length > 2000) push(errors, 'message', '≤ 2000 caractères')
  if (errors.length) throw new ValidationError(errors)
  return { message }
}
