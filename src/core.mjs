import { createRotation } from './rotation.mjs'
import { createDeadLetters } from './dead-letter.mjs'
import { createWebhookPolicy } from './webhook-policy.mjs'
import { createAdminAudit } from './admin-audit.mjs'
import { requireScopes } from './permissions.mjs'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import pkg from '../package.json' with { type: 'json' }
import { openStore } from './store.mjs'
import { AppError, ValidationError } from './errors.mjs'
import { loadPlans, planOf, publicCatalog, ALL_SCOPES } from './plans.mjs'
import {
  generateApiKey, generateWebhookSecret, parseApiKey, randomToken,
  safeEqualHex, safeEqualString, sha256Hex, signWebhook
} from './security.mjs'
import {
  validateKeyCreate, validateNotification, validateNotificationPatch, validateWebhookCreate
} from './validate.mjs'
import { createModules } from './modules.mjs'

export const VERSION = pkg.version
export function deliveryAttempts(value = 2) {
  if (!['number','string'].includes(typeof value) || !/^[1-6]$/.test(String(value))) {
    throw new RangeError('WHISPER_WEBHOOK_ATTEMPTS attend un entier de 1 à 6')
  }
  return Number(value)
}
const DELIVERY_TIMEOUT_MS = 4000
const RETRY_MS = 250

function parseJson(value, fallback) {
  try { return JSON.parse(value) } catch { return fallback }
}

export function createCore(options = {}) {
  const {
    dbPath = ':memory:',
    plans = loadPlans(),
    adminKey = null,
    now = () => new Date(),
    modulesRoot = undefined,
    webhookTargets = [], allowLoopbackForTests = false,
    quiet = true
  } = options

  const maxAttempts = deliveryAttempts(options.webhookAttempts)
  const destinations = createWebhookPolicy({webhookTargets, allowLoopbackForTests})
  const store = openStore(dbPath, { plans })
  const rotation = createRotation(store, now)
  const proofs = new WeakMap()
  const dead = createDeadLetters(store, now)
  const record = createAdminAudit(store, plans)
  const modules = createModules(modulesRoot)
  const adminHash = adminKey ? sha256Hex(adminKey) : null
  const issued = new Map() // stream tickets
  const subscribers = new Set()
  const rateWindows = new Map()
  const shutdown = new AbortController()
  let worker = null
  let inFlight = null
  let writeCount = 0
  const bootedAt = now().toISOString()

  const iso = (d = now()) => new Date(d).toISOString()
  const period = (d = now()) => iso(d).slice(0, 7)

  function publicKey(row) {
    if (!row) return null
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      plan: row.plan,
      scopes: parseJson(row.scopes, []),
      status: row.status,
      created_at: row.created_at,
      last_used_at: row.last_used_at || null,
      revoked_at: row.revoked_at || null,
      muted_until: row.muted_until || null
    }
  }

  function rowToNotification(row) {
    return {
      id: row.id,
      source: row.source,
      title: row.title,
      body: row.body,
      level: row.level,
      priority: row.priority,
      deep_link: row.deep_link || null,
      tags: parseJson(row.tags, []),
      data: parseJson(row.data, {}),
      created_at: row.created_at,
      read: Boolean(row.read_at),
      read_at: row.read_at || null,
      dismissed_at: row.dismissed_at || null,
      expires_at: row.expires_at || null
    }
  }

  function makeIdentity(row) {
    return {
      kind: 'key',
      id: row.id,
      created_at: row.created_at,
      name: row.name,
      prefix: row.prefix,
      planId: row.plan,
      plan: planOf(plans, row.plan),
      scopes: new Set(parseJson(row.scopes, [])),
      isAdmin: false
    }
  }

  const adminIdentity = () => ({
    kind: 'admin',
    id: 'admin',
    name: 'admin',
    prefix: 'admin',
    planId: 'premium',
    plan: planOf(plans, 'premium'),
    scopes: new Set(['*']),
    isAdmin: true
  })

  function resolveIdentity(token) {
    if (typeof token !== 'string' || !token) return { error: 'missing_key' }
    if (adminHash && safeEqualString(token, adminKey)) return { identity: adminIdentity() }
    const parsed = parseApiKey(token)
    if (!parsed) return { error: 'invalid_key' }
    const hash = sha256Hex(token)
    const current = store.get('SELECT * FROM api_keys WHERE prefix = ?', [parsed.prefix])
    const row = current && safeEqualHex(current.hash, hash) ? current : rotation.lookupPrevious(parsed.prefix, hash)
    if (!row) return { error: 'invalid_key' }
    if (row.status !== 'active') return { error: 'key_revoked' }
    // Seule cette télémétrie est arrondie. La clé et les droits restent relus à chaque accès.
    const used = now()
    const elapsed = +new Date(used) - Date.parse(row.last_used_at)
    if (!Number.isFinite(elapsed) || elapsed >= 60000 || elapsed < 0) {
      store.run('UPDATE api_keys SET last_used_at = ? WHERE id = ? AND last_used_at IS ? AND status = ?',
        [iso(used), row.id, row.last_used_at, 'active'])
    }
    const identity = makeIdentity(row)
    proofs.set(identity, {prefix: parsed.prefix, hash})
    return { identity }
  }

  // ---------------------------------------------------------------- keys
  function currentIdentity(identity, ...scopes) {
    if (identity.isAdmin === true) return adminIdentity()
    const row = store.get('SELECT * FROM api_keys WHERE id = ?', [identity.id])
    if (row?.status !== 'active') throw new AppError(401, 'key_revoked', 'Clé inactive')
    const proof = proofs.get(identity)
    if (proof && !safeEqualHex(row.hash, proof.hash)) {
      if (rotation.lookupPrevious(proof.prefix, proof.hash)?.id !== row.id) {
        throw new AppError(401, 'invalid_key', 'Clé remplacée')
      }
      if (scopes.includes('stream')) throw new AppError(403, 'key_rotated', 'Utiliser la nouvelle clé pour le flux')
    }
    const fresh = makeIdentity(row)
    if (proof) proofs.set(fresh, proof)
    requireScopes(fresh, ...scopes)
    return fresh
  }

  function createKey(input, requestId) {
    const clean = validateKeyCreate(input, Object.keys(plans.plans))
    const { token, prefix, hash } = generateApiKey()
    const id = 'key_' + randomUUID().replace(/-/g, '')
    const createdAt = iso()
    store.tx(() => {
      store.run(
        'INSERT INTO api_keys (id, name, prefix, hash, plan, scopes, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
        [id, clean.name, prefix, hash, clean.plan, JSON.stringify(clean.scopes), 'active', createdAt]
      )
      record({ action: 'create', keyId: id, requestId, before: null, after: clean.plan, at: createdAt })
    })
    return { token, key: publicKey(store.get('SELECT * FROM api_keys WHERE id = ?', [id])) }
  }

  function listKeys() {
    return store.all('SELECT * FROM api_keys ORDER BY created_at DESC').map(publicKey)
  }

  function revokeKey(id, requestId) {
    store.tx(() => {
      const row = store.get('SELECT status FROM api_keys WHERE id = ?', [id])
      if (!row) throw new AppError(404, 'not_found', 'Clé introuvable')
      if (row.status === 'revoked') return
      const at = iso()
      store.run("UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ?", [at, id])
      cancelOutbox(id)
      record({ action: 'revoke', keyId: id, requestId, before: row.status, after: 'revoked', at })
    })
    closeStreams(id)
    return publicKey(store.get('SELECT * FROM api_keys WHERE id = ?', [id]))
  }

  function closeStreams(id) {
    for (const [ticket, record] of issued) if (record.identity.id === id) issued.delete(ticket)
    for (const sub of subscribers) {
      if (sub.identity.id !== id) continue
      subscribers.delete(sub)
      sub.res.end()
    }
  }

  function rotateKey(id, graceSeconds = 0, requestId) {
    const result = rotation.rotate(id, graceSeconds, ({keyId, at}) =>
      record({action:'rotate', keyId, requestId, at, before:'active', after:'active'}))
    closeStreams(id)
    return result
  }

  function changePlan(id, planId, requestId) {
    if (typeof planId !== 'string' || !Object.hasOwn(plans.plans, planId)) throw new ValidationError([{ field: 'plan', issue: `plans: ${Object.keys(plans.plans).join(', ')}` }])
    store.tx(() => {
      const row = store.get('SELECT plan FROM api_keys WHERE id = ?', [id])
      if (!row) throw new AppError(404, 'not_found', 'Clé introuvable')
      if (row.plan === planId) return
      record({ action: 'plan', keyId: id, requestId, before: row.plan, after: planId, at: iso() })
      store.run('UPDATE api_keys SET plan = ? WHERE id = ?', [planId, id])
      if (!plans.plans[planId].features.webhooks) cancelOutbox(id)
    })
    return publicKey(store.get('SELECT * FROM api_keys WHERE id = ?', [id]))
  }

  // ------------------------------------------------------------- usage / rate
  function usageFor(identity, date = now()) {
    const p = period(date)
    const row = store.get('SELECT count FROM usage WHERE key_id = ? AND period = ?', [identity.id, p])
    const used = row ? row.count : 0
    if (identity.isAdmin) {
      return { period: p, used, limit: null, remaining: null, reset_at: null, unlimited: true }
    }
    const limit = identity.plan.quota_month
    const d = new Date(date)
    const reset = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0)).toISOString()
    return { period: p, used, limit, remaining: Math.max(0, limit - used), reset_at: reset, unlimited: false }
  }

  function checkRate(identity) {
    const nowSec = Math.floor(now().getTime() / 1000)
    const windowId = Math.floor(nowSec / 60)
    const limit = identity.plan.rate_per_minute
    let win = rateWindows.get(identity.id)
    if (!win || win.window !== windowId) {
      win = { window: windowId, count: 0 }
      rateWindows.set(identity.id, win)
    }
    win.count += 1
    return {
      ok: win.count <= limit,
      limit,
      remaining: Math.max(0, limit - win.count),
      reset: (windowId + 1) * 60,
      retry_after: Math.max(1, (windowId + 1) * 60 - nowSec)
    }
  }

  // ----------------------------------------------------------- notifications
  function scopeKey(identity) { return identity.isAdmin ? 'admin' : identity.id }

  function emitNotification(notification, event = 'notification', ownerKeyId) {
    for (const sub of subscribers) {
      if (sub.identity.isAdmin || sub.identity.id === ownerKeyId || ownerKeyId === undefined) {
        try {
          sub.res.write(`event: ${event}\nid: ${notification?.id || 'event'}\ndata: ${JSON.stringify(notification)}\n\n`)
        } catch { /* subscriber is closing */ }
      }
    }
  }

  function emitRaw(ownerKeyId, event, data) {
    for (const sub of subscribers) {
      if (sub.identity.isAdmin || sub.identity.id === ownerKeyId) {
        try { sub.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) } catch { /* ignore */ }
      }
    }
  }

  function writeNotification(identity, input, opts = {}) {
    const { idempotencyKey = null } = opts
    if (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 100)) {
      throw new ValidationError([{ field: 'Idempotency-Key', issue: 'en-tête ≤ 100 caractères attendu' }])
    }
    const keyId = scopeKey(identity)
    // Après BEGIN IMMEDIATE, relire le forfait et les droits avant même un rejeu.
    identity = currentIdentity(identity, 'notify:write')
    const canRead = identity.isAdmin || identity.scopes.has('notify:read')
    const instant = now()
    const clean = validateNotification(input, { plan: identity.plan, now: instant })
    const createdAt = iso(instant)
    if (idempotencyKey) {
      const existing = store.get('SELECT * FROM notifications WHERE key_id = ? AND idempotency_key = ?', [keyId, idempotencyKey])
      if (existing && (!existing.expires_at || existing.expires_at > createdAt)) {
        const notification = canRead
          ? rowToNotification(existing) : { id: existing.id }
        return { result: { notification, replayed: true, status: 200 }, keyId,
          usage: canRead ? usageFor(identity, instant) : null }
      }
      if (existing) store.run('DELETE FROM notifications WHERE id = ?', [existing.id])
    }
    const usage = usageFor(identity, instant)
    if (!identity.isAdmin && usage.used >= usage.limit) {
      if (!identity.scopes.has('notify:read')) throw new AppError(402, 'quota_exceeded', 'Quota mensuel atteint')
      throw new AppError(402, 'quota_exceeded', `Quota mensuel atteint pour le plan ${identity.planId}`, {
        plan: identity.planId, quota: usage.limit, used: usage.used, period: usage.period,
        upgrade: 'Voir /v1/plans ou demander un changement de plan à l’administrateur.'
      })
    }
    const id = 'ntf_' + randomUUID().replace(/-/g, '')
    store.run(
      `INSERT INTO notifications
         (id, key_id, source, title, body, level, priority, deep_link, tags, data, created_at, expires_at, idempotency_key)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, keyId, clean.source, clean.title, clean.body, clean.level, clean.priority, clean.deep_link,
        JSON.stringify(clean.tags), JSON.stringify(clean.data), createdAt, clean.expires_at || null, idempotencyKey]
    )
    store.run(
      `INSERT INTO usage (key_id, period, count) VALUES (?, ?, 1)
       ON CONFLICT(key_id, period) DO UPDATE SET count = count + 1`, [keyId, usage.period]
    )
    const notification = rowToNotification(store.get('SELECT * FROM notifications WHERE id = ?', [id]))
    enqueueWebhooks(keyId, 'notification.created', notification)
    usage.used++
    if (!usage.unlimited) usage.remaining--
    return { result: { notification, replayed: false, status: 201 }, keyId, usage: canRead ? usage : null }
  }

  // Seuls les éléments validés par COMMIT peuvent sortir de la transaction.
  function publishNotifications(outcomes) {
    let created = 0
    for (const { result, keyId } of outcomes) {
      if (result?.status !== 201) continue
      emitNotification(result.notification, 'notification', keyId)
      created++
    }
    if (!created) return
    writeCount += created
    // L'entretien est aussi repris par maintain(). Son échec ne doit pas faire
    // passer une écriture déjà validée pour une écriture à rejouer.
    try {
      startDelivery()
      if (writeCount % 50 < created) pruneExpired()
    } catch (error) {
      if (!quiet) console.error('maintenance', error.code || error.name)
    }
  }

  function createNotification(identity, input, opts) {
    const outcome = store.tx(() => writeNotification(identity, input, opts))
    publishNotifications([outcome])
    return outcome.result
  }

  function isolatedWrite({ identity, input, opts }) {
    store.raw.exec('SAVEPOINT notification')
    let outcome
    try {
      outcome = writeNotification(identity, input, opts)
    } catch (error) {
      store.raw.exec('ROLLBACK TO notification')
      outcome = { error }
    }
    store.raw.exec('RELEASE notification')
    return outcome
  }

  let pending = []
  let scheduled, firstAt
  function flushNotifications() {
    if (!pending.length) return
    clearImmediate(scheduled)
    const items = pending
    pending = []
    let outcomes
    try {
      outcomes = store.tx(() => items.length === 1
        ? [writeNotification(items[0].identity, items[0].input, items[0].opts)]
        : items.map(isolatedWrite))
    } catch (error) {
      // Une erreur BEGIN, SAVEPOINT ou COMMIT invalide le lot complet.
      for (const item of items) item.reject(error)
      return
    }
    publishNotifications(outcomes)
    outcomes.forEach((outcome, i) => {
      if (outcome.error) items[i].reject(outcome.error)
      else items[i].resolve(outcome)
    })
  }

  // Une seule attente jusqu'à la fin du tour d'E/S, sans minuterie par requête.
  function queueNotification(identity, input, opts) {
    if (shutdown.signal.aborted) return Promise.reject(new AppError(503, 'closing', 'Service fermé'))
    return new Promise((resolve, reject) => {
      if (!pending.length) {
        firstAt = performance.now()
        scheduled = setImmediate(flushNotifications)
      }
      pending.push({ identity, input, opts, resolve, reject })
      if (pending.length === 16 || performance.now() - firstAt >= 3) flushNotifications()
    })
  }

  function pruneExpired() {
    const at = iso()
    store.run('DELETE FROM notifications WHERE expires_at IS NOT NULL AND expires_at <= ?', [at])
  }

  function ownNotification(identity, id) {
    const row = store.get('SELECT rowid AS _rowid, * FROM notifications WHERE id = ?', [id])
    if (!row || (row.expires_at && row.expires_at <= iso())) throw new AppError(404, 'not_found', 'Notification introuvable')
    if (!identity.isAdmin && row.key_id !== identity.id) throw new AppError(404, 'not_found', 'Notification introuvable')
    return row
  }

  function getNotification(identity, id) {
    identity = currentIdentity(identity, 'notify:read')
    return rowToNotification(ownNotification(identity, id))
  }

  function listNotifications(identity, query = {}) {
    identity = currentIdentity(identity, 'notify:read')
    const limitRaw = Number.parseInt(query.limit ?? '50', 10)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, limitRaw)) : 50
    const at = iso()
    const where = ['dismissed_at IS NULL', '(expires_at IS NULL OR expires_at > ?)']
    const params = [at]
    if (!identity.isAdmin) { where.push('key_id = ?'); params.push(identity.id) }
    if (query.source) { where.push('source = ?'); params.push(String(query.source)) }
    if (query.level) { where.push('level = ?'); params.push(String(query.level)) }
    if (query.unread === '1' || query.unread === 'true') where.push('read_at IS NULL')
    if (query.since) { where.push('created_at > ?'); params.push(String(query.since)) }
    if (query.cursor) {
      const c = Number.parseInt(query.cursor, 10)
      if (Number.isFinite(c)) { where.push('rowid < ?'); params.push(c) }
    }
    const rows = store.all(
      `SELECT rowid AS _rowid, * FROM notifications WHERE ${where.join(' AND ')} ORDER BY rowid DESC LIMIT ?`,
      [...params, limit + 1]
    )
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    return {
      items: page.map(rowToNotification),
      next_cursor: hasMore ? String(page[page.length - 1]._rowid) : null
    }
  }

  function updateNotification(identity, id, patch) {
    const clean = validateNotificationPatch(patch)
    const { updated, keyId } = store.tx(() => {
      identity = currentIdentity(identity, 'notify:write', 'notify:read')
      const row = ownNotification(identity, id)
      const at = iso()
      const readAt = clean.read === undefined ? row.read_at : (clean.read ? (row.read_at || at) : null)
      const dismissedAt = clean.dismissed === undefined ? row.dismissed_at : (clean.dismissed ? (row.dismissed_at || at) : null)
      store.run('UPDATE notifications SET read_at = ?, dismissed_at = ? WHERE id = ?', [readAt, dismissedAt, id])
      const updated = rowToNotification({ ...row, read_at: readAt, dismissed_at: dismissedAt })
      if (clean.read === true && !row.read_at) enqueueWebhooks(row.key_id, 'notification.read', updated)
      if (clean.dismissed === true && !row.dismissed_at) enqueueWebhooks(row.key_id, 'notification.dismissed', updated)
      return { updated, keyId: row.key_id }
    })
    emitNotification(updated, 'notification.updated', keyId)
    startDelivery()
    return updated
  }

  function readAll(identity) {
    const updated = store.tx(() => {
      identity = currentIdentity(identity, 'notify:write', 'notify:read')
      const at = iso()
      const sql = `UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND dismissed_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?)`
      const res = identity.isAdmin
        ? store.run(sql, [at, at])
        : store.run(sql + ' AND key_id = ?', [at, at, identity.id])
      return Number(res.changes || 0)
    })
    emitRaw(identity.isAdmin ? undefined : identity.id, 'notifications.read_all', { updated })
    return { updated }
  }

  function stats(identity) {
    identity = currentIdentity(identity, 'notify:read')
    const at = iso()
    const where = ['dismissed_at IS NULL', '(expires_at IS NULL OR expires_at > ?)']
    const params = [at]
    if (!identity.isAdmin) { where.push('key_id = ?'); params.push(identity.id) }
    const w = where.join(' AND ')
    const base = store.get(`SELECT COUNT(*) AS total, SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread, MAX(created_at) AS last_at FROM notifications WHERE ${w}`, params)
    const bySource = store.all(`SELECT source, COUNT(*) AS count FROM notifications WHERE ${w} GROUP BY source ORDER BY count DESC`, params)
    const byLevel = store.all(`SELECT level, COUNT(*) AS count FROM notifications WHERE ${w} GROUP BY level ORDER BY count DESC`, params)
    return {
      total: Number(base.total || 0),
      unread: Number(base.unread || 0),
      last_at: base.last_at || null,
      by_source: bySource,
      by_level: byLevel
    }
  }

  // ------------------------------------------------------------- stream bus
  function issueStreamTicket(identity) {
    identity = currentIdentity(identity, 'notify:read', 'stream')
    const ticket = randomToken(24)
    const expiresMs = now().getTime() + 60_000
    // L'identité reste liée à l'empreinte privée, même si une autre connexion change la clé.
    issued.set(ticket, { identity, expires:expiresMs })
    // prune old tickets
    const t = now().getTime()
    for (const [k, v] of issued) if (v.expires <= t) issued.delete(k)
    return { ticket, expires_at: new Date(expiresMs).toISOString(), ttl_s: 60 }
  }

  function consumeStreamTicket(ticket) {
    if (typeof ticket !== 'string' || !ticket) return null
    const record = issued.get(ticket)
    if (!record) return null
    issued.delete(ticket)
    if (record.expires <= now().getTime()) return null
    try { return currentIdentity(record.identity, 'notify:read', 'stream') }
    catch (error) {
      if (error instanceof AppError && [401, 403].includes(error.status)) return null
      throw error
    }
  }

  function subscribe(res, ticketIdentity) {
    const sub = { identity: ticketIdentity, res }
    subscribers.add(sub)
    try { res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, version: VERSION })}\n\n`) } catch { /* ignore */ }
    return () => subscribers.delete(sub)
  }

  // --------------------------------------------------------------- webhooks
  function webhookPublic(row, withSecret = false) {
    const out = {
      id: row.id,
      url: row.url,
      events: parseJson(row.events, []),
      description: row.description || '',
      active: Boolean(row.active),
      created_at: row.created_at
    }
    if (withSecret) out.secret = row.secret
    return out
  }

  function createWebhook(identity, input) {
    return store.tx(() => {
      identity = currentIdentity(identity, 'webhooks:write')
      if (!identity.plan.features.webhooks) {
        throw new AppError(403, 'plan_feature_locked', 'Les webhooks exigent le plan Pro ou supérieur', {
          feature: 'webhooks', current_plan: identity.planId, required_plan: 'pro'
        })
      }
      const clean = validateWebhookCreate(input)
      destinations.assertAllowed(clean.url)
      const id = 'whk_' + randomUUID().replace(/-/g, '')
      const secret = generateWebhookSecret()
      store.run(
        'INSERT INTO webhooks (id, key_id, url, secret, events, description, active, created_at) VALUES (?,?,?,?,?,?,1,?)',
        [id, scopeKey(identity), clean.url, secret, JSON.stringify(clean.events), clean.description, iso()]
      )
      return webhookPublic(store.get('SELECT * FROM webhooks WHERE id = ?', [id]), true)
    })
  }

  function listWebhooks(identity) {
    identity = currentIdentity(identity, 'webhooks:write')
    const rows = identity.isAdmin
      ? store.all('SELECT * FROM webhooks ORDER BY created_at DESC')
      : store.all('SELECT * FROM webhooks WHERE key_id = ? ORDER BY created_at DESC', [identity.id])
    return rows.map(r => webhookPublic(r, false))
  }

  function deleteWebhook(identity, id) {
    return store.tx(() => {
      identity = currentIdentity(identity, 'webhooks:write')
      const row = store.get('SELECT * FROM webhooks WHERE id = ?', [id])
      if (!row || (!identity.isAdmin && row.key_id !== identity.id)) throw new AppError(404, 'not_found', 'Webhook introuvable')
      store.run('DELETE FROM webhooks WHERE id = ?', [id])
      return { id, deleted: true }
    })
  }

  function cancelOutbox(keyId) {
    store.run('DELETE FROM webhook_dead_letters WHERE webhook_id IN (SELECT id FROM webhooks WHERE key_id = ?)', [keyId])
    store.run('DELETE FROM webhook_outbox WHERE webhook_id IN (SELECT id FROM webhooks WHERE key_id = ?)', [keyId])
  }

  function mayDeliver(keyId) {
    if (keyId === 'admin') return Boolean(adminHash)
    const key = store.get('SELECT status, plan, scopes FROM api_keys WHERE id = ?', [keyId])
    return key?.status === 'active' && plans.plans[key.plan]?.features.webhooks &&
      parseJson(key.scopes, []).includes('webhooks:write')
  }

  // Même transaction que la mutation. Le corps signé est immuable, même après une modification.
  function enqueueWebhooks(keyId, event, notification) {
    const hooks = store.all('SELECT id, events FROM webhooks WHERE key_id = ? AND active = 1', [keyId])
    if (!hooks.length || !mayDeliver(keyId)) return
    const payload = JSON.stringify({
      id: 'evt_' + randomUUID().replace(/-/g, ''), event, created_at: iso(), notification
    })
    for (const hook of hooks) {
      const events = parseJson(hook.events, [])
      if (!events.includes(event) && !events.includes('*')) continue
      store.run(`INSERT INTO webhook_outbox (delivery_id, webhook_id, notification_id, event, payload, due_ms)
        VALUES (?, ?, ?, ?, ?, ?)`,
      ['dlv_' + randomUUID().replace(/-/g, ''), hook.id, notification.id, event, payload, Date.now()])
    }
  }

  // Réserver et compter AVANT l'appel HTTP. Un arrêt brutal laisse un bail récupérable.
  function claimDelivery() {
    return store.tx(() => {
      const job = store.get('SELECT * FROM webhook_outbox ORDER BY due_ms, rowid LIMIT 1')
      if (!job) return null
      const wait = job.due_ms - Date.now()
      if (wait > 0) return { wait: Math.min(wait, RETRY_MS) }
      const hook = store.get(`SELECT w.id, w.key_id, w.url, w.secret FROM webhooks w
        JOIN notifications n ON n.key_id = w.key_id
        WHERE w.id = ? AND w.active = 1 AND n.id = ? AND (n.expires_at IS NULL OR n.expires_at > ?)`,
      [job.webhook_id, job.notification_id, iso()])
      if (job.log_id) {
        store.run("UPDATE webhook_deliveries SET status = 'unknown', error = 'interrupted' WHERE id = ? AND status = 'sending'", [job.log_id])
      }
      if (!hook || !mayDeliver(hook.key_id)) {
        store.run('DELETE FROM webhook_outbox WHERE delivery_id = ?', [job.delivery_id])
        return { skipped: true }
      }
      if (job.attempt >= maxAttempts) {
        if (!dead.park(job, 'interrupted', iso())) throw new Error('Bail de livraison incohérent')
        return { skipped: true }
      }
      const log = store.run(`INSERT INTO webhook_deliveries
        (webhook_id, notification_id, event, status, attempt, created_at) VALUES (?, ?, ?, 'sending', ?, ?)`,
      [job.webhook_id, job.notification_id, job.event, job.attempt + 1, iso()])
      const lease = Date.now() + DELIVERY_TIMEOUT_MS + 1000
      store.run('UPDATE webhook_outbox SET attempt = attempt + 1, log_id = ?, due_ms = ? WHERE delivery_id = ?',
        [log.lastInsertRowid, lease, job.delivery_id])
      return { ...job, attempt: job.attempt + 1, log_id: log.lastInsertRowid, hook }
    })
  }

  function finishDelivery(job, status, code = null, error = null) {
    store.tx(() => {
      store.run(`UPDATE webhook_deliveries SET status = ?, response_code = ?, error = ?
        WHERE id = ? AND status = 'sending'`, [status, code, error, job.log_id])
      const ref = [job.delivery_id, job.log_id]
      if (status === 'delivered') {
        store.run('DELETE FROM webhook_outbox WHERE delivery_id = ? AND log_id = ?', ref)
      } else if (job.attempt >= maxAttempts || error === 'target_denied') {
        dead.park(job, error || (code ? 'http_' + code : 'failed'), iso())
      } else {
        store.run('UPDATE webhook_outbox SET due_ms = ? WHERE delivery_id = ? AND log_id = ?',
          [Date.now() + RETRY_MS * 2 ** (job.attempt - 1), ...ref])
      }
    })
  }

  function replayDelivery(deliveryId) {
    if (shutdown.signal.aborted) return false
    const queued = dead.replay(deliveryId, (keyId, url) => {
      if (!mayDeliver(keyId)) return false
      try { destinations.assertAllowed(url) } catch { return false }
      return true
    })
    if (queued) startDelivery()
    return queued
  }

  // Le DNS a pu prendre plusieurs secondes. Revalider le bail et le propriétaire avant le POST.
  function stillAuthorized(job) {
    return !shutdown.signal.aborted && mayDeliver(job.hook.key_id) &&
      Boolean(store.get(`SELECT 1 FROM webhook_outbox o
        JOIN webhooks w ON w.id = o.webhook_id AND w.active = 1
        JOIN notifications n ON n.id = o.notification_id AND n.key_id = w.key_id
        WHERE o.delivery_id = ? AND o.log_id = ? AND w.key_id = ? AND w.url = ?
          AND (n.expires_at IS NULL OR n.expires_at > ?)`,
        [job.delivery_id, job.log_id, job.hook.key_id, job.hook.url, iso()]))
  }

  async function drainOutbox() {
    while (!shutdown.signal.aborted) {
      const job = claimDelivery()
      if (!job) return
      if (job.skipped) continue
      if (job.wait) {
        await sleep(job.wait, null, { signal: shutdown.signal })
        continue
      }
      inFlight = job
      const timestamp = Math.floor(now().getTime() / 1000)
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(DELIVERY_TIMEOUT_MS)])
      let code = null
      let failure = null
      try {
        const response = await destinations.post(job.hook.url, {
          signal, stillAllowed: () => stillAuthorized(job),
          headers: {
            'content-type': 'application/json',
            'user-agent': `WHISPER-ECHO/${VERSION}`,
            'x-whisper-event': job.event,
            'x-whisper-delivery': job.delivery_id,
            'x-whisper-signature': signWebhook(job.hook.secret, timestamp, job.payload)
          },
          body: job.payload
        })
        code = response.status
        response.body?.cancel().catch(() => {})
      } catch (error) {
        failure = error instanceof ValidationError ? 'target_denied' :
          signal.reason?.name === 'TimeoutError' ? 'timeout' : 'network_error'
      }
      if (shutdown.signal.aborted) return
      finishDelivery(job, code >= 200 && code < 300 ? 'delivered' : 'failed', code, failure)
      inFlight = null
    }
  }

  function startDelivery() {
    if (worker || shutdown.signal.aborted || !store.get('SELECT 1 FROM webhook_outbox LIMIT 1')) return
    // La transaction SQLite est terminée avant la première requête HTTP.
    worker = Promise.resolve().then(drainOutbox).then(() => {
      worker = null
      startDelivery()
    }, error => {
      worker = null
      if (!shutdown.signal.aborted && !quiet) console.error('webhook queue', error.code || error.name)
    })
  }

  async function whenIdle() {
    while (worker) await worker
  }

  function maintain() {
    pruneExpired()
    rotation.prune()
    startDelivery()
  }

  maintain()
  const maintenance = setInterval(() => {
    try { maintain() } catch (error) {
      if (!quiet) console.error('maintenance', error.code || error.name)
    }
  }, 60_000)
  maintenance.unref()

  // ------------------------------------------------------------------- chat
  async function chat(identity, message) {
    identity = currentIdentity(identity, 'chat')
    function need(scope) {
      if (!identity.isAdmin && !identity.scopes.has(scope)) throw new AppError(403, 'forbidden_scope', 'Droit requis : ' + scope)
    }
    need('chat')
    const record = await modules.chatbot()
    const ctx = {
      version: VERSION,
      now: () => iso(),
      status() {
        need('notify:read')
        const u = usageFor(identity)
        const s = stats(identity)
        return { plan: identity.planId, period: u.period, used: u.used, limit: u.limit, remaining: u.remaining, unread: s.unread, total: s.total }
      },
      list(query = {}) { need('notify:read'); return listNotifications(identity, query) },
      stats() { need('notify:read'); return stats(identity) },
      create(input) { need('notify:write'); return createNotification(identity, { ...input, source: input.source || 'chat' }, {}) },
      update(id, patch) { need('notify:read'); need('notify:write'); return updateNotification(identity, id, patch) },
      find(prefix) {
        need('notify:read')
        if (typeof prefix !== 'string' || prefix.length < 3) return null
        const { items } = listNotifications(identity, { limit: 100 })
        return items.find(n => n.id === prefix) || items.find(n => n.id.startsWith(prefix)) || null
      }
    }
    return record.module.handleMessage(message, ctx)
  }

  function close() {
    if (shutdown.signal.aborted) return
    clearInterval(maintenance)
    shutdown.abort()
    flushNotifications()
    if (inFlight) finishDelivery(inFlight, 'unknown', null, 'interrupted')
    for (const sub of subscribers) {
      try { sub.res.end() } catch { /* ignore */ }
    }
    subscribers.clear()
    store.close()
  }

  return {
    VERSION,
    plans,
    store,
    modules,
    adminIdentity,
    resolveIdentity,
    publicCatalog: () => publicCatalog(plans),
    usageFor,
    checkRate,
    createKey, listKeys, revokeKey, rotateKey, changePlan,
    createNotification, queueNotification, listNotifications, getNotification, updateNotification, readAll, stats, pruneExpired,
    issueStreamTicket, consumeStreamTicket, subscribe,
    createWebhook, listWebhooks, deleteWebhook, whenIdle,
    listFailedDeliveries: dead.list, replayDelivery,
    chat,
    bootedAt,
    close,
    // exposed for tests and maintenance
    _store: store,
    _subscribers: subscribers
  }
}

export { ALL_SCOPES }
