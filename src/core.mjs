import { createHash, randomUUID } from 'node:crypto'
import { openStore } from './store.mjs'
import { AppError, ValidationError } from './errors.mjs'
import { loadPlans, planOf, publicCatalog, ALL_SCOPES } from './plans.mjs'
import {
  generateApiKey, generateAdminKey, generateWebhookSecret, parseApiKey, randomId, randomToken,
  safeEqualHex, safeEqualString, sha256Hex, signWebhook
} from './security.mjs'
import {
  validateKeyCreate, validateNotification, validateNotificationPatch, validateWebhookCreate
} from './validate.mjs'
import { createModules } from './modules.mjs'

export const VERSION = '1.0.0'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }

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
    fetchImpl = globalThis.fetch,
    quiet = true
  } = options

  const store = openStore(dbPath)
  const modules = createModules(modulesRoot)
  const adminHash = adminKey ? sha256Hex(adminKey) : null
  const issued = new Map() // stream tickets
  const subscribers = new Set()
  const rateWindows = new Map()
  const pendingWebhooks = new Set()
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
    const row = store.get('SELECT * FROM api_keys WHERE prefix = ?', [parsed.prefix])
    if (!row || !safeEqualHex(row.hash, sha256Hex(token))) return { error: 'invalid_key' }
    if (row.status !== 'active') return { error: 'key_revoked' }
    store.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [iso(), row.id])
    return { identity: makeIdentity(row) }
  }

  // ---------------------------------------------------------------- keys
  function createKey(input) {
    const clean = validateKeyCreate(input, Object.keys(plans.plans))
    const { token, prefix, hash } = generateApiKey()
    const id = 'key_' + randomUUID().replace(/-/g, '')
    const createdAt = iso()
    store.run(
      'INSERT INTO api_keys (id, name, prefix, hash, plan, scopes, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, clean.name, prefix, hash, clean.plan, JSON.stringify(clean.scopes), 'active', createdAt]
    )
    return { token, key: publicKey(store.get('SELECT * FROM api_keys WHERE id = ?', [id])) }
  }

  function listKeys() {
    return store.all('SELECT * FROM api_keys ORDER BY created_at DESC').map(publicKey)
  }

  function revokeKey(id) {
    const row = store.get('SELECT * FROM api_keys WHERE id = ?', [id])
    if (!row) throw new AppError(404, 'not_found', 'Clé introuvable')
    if (row.status !== 'revoked') {
      store.run("UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ?", [iso(), id])
    }
    return publicKey(store.get('SELECT * FROM api_keys WHERE id = ?', [id]))
  }

  function changePlan(id, planId) {
    if (!plans.plans[planId]) throw new ValidationError([{ field: 'plan', issue: `plans: ${Object.keys(plans.plans).join(', ')}` }])
    const row = store.get('SELECT * FROM api_keys WHERE id = ?', [id])
    if (!row) throw new AppError(404, 'not_found', 'Clé introuvable')
    store.run('UPDATE api_keys SET plan = ? WHERE id = ?', [planId, id])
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

  function createNotification(identity, input, opts = {}) {
    const { idempotencyKey = null } = opts
    if (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 100)) {
      throw new ValidationError([{ field: 'Idempotency-Key', issue: 'en-tête ≤ 100 caractères attendu' }])
    }
    const clean = validateNotification(input, { plan: identity.plan, now: now() })
    const keyId = scopeKey(identity)
    if (idempotencyKey) {
      const existing = store.get('SELECT * FROM notifications WHERE key_id = ? AND idempotency_key = ?', [keyId, idempotencyKey])
      if (existing) return { notification: rowToNotification(existing), replayed: true, status: 200 }
    }
    const usage = usageFor(identity)
    if (!identity.isAdmin && usage.used >= usage.limit) {
      throw new AppError(402, 'quota_exceeded', `Quota mensuel atteint pour le plan ${identity.planId}`, {
        plan: identity.planId, quota: usage.limit, used: usage.used, period: usage.period,
        upgrade: 'Voir /v1/plans ou demander un changement de plan à l’administrateur.'
      })
    }
    const id = 'ntf_' + randomUUID().replace(/-/g, '')
    const createdAt = iso()
    try {
      store.tx(() => {
        store.run(
          `INSERT INTO notifications
             (id, key_id, source, title, body, level, priority, deep_link, tags, data, created_at, expires_at, idempotency_key)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [id, keyId, clean.source, clean.title, clean.body, clean.level, clean.priority, clean.deep_link,
            JSON.stringify(clean.tags), JSON.stringify(clean.data), createdAt, clean.expires_at || null, idempotencyKey]
        )
        store.run(
          `INSERT INTO usage (key_id, period, count) VALUES (?, ?, 1)
           ON CONFLICT(key_id, period) DO UPDATE SET count = count + 1`,
          [keyId, period()]
        )
      })
    } catch (error) {
      if (idempotencyKey && /UNIQUE/i.test(String(error?.message))) {
        const existing = store.get('SELECT * FROM notifications WHERE key_id = ? AND idempotency_key = ?', [keyId, idempotencyKey])
        if (existing) return { notification: rowToNotification(existing), replayed: true, status: 200 }
      }
      throw error
    }
    const row = store.get('SELECT * FROM notifications WHERE id = ?', [id])
    const notification = rowToNotification(row)
    emitNotification(notification, 'notification', keyId)
    dispatchWebhooks(keyId, 'notification.created', notification)
    writeCount += 1
    if (writeCount % 50 === 0) pruneExpired()
    return { notification, replayed: false, status: 201 }
  }

  function pruneExpired() {
    const at = iso()
    store.run('DELETE FROM notifications WHERE expires_at IS NOT NULL AND expires_at <= ?', [at])
  }

  function ownNotification(identity, id) {
    const row = store.get('SELECT rowid AS _rowid, * FROM notifications WHERE id = ?', [id])
    if (!row) throw new AppError(404, 'not_found', 'Notification introuvable')
    if (!identity.isAdmin && row.key_id !== identity.id) throw new AppError(404, 'not_found', 'Notification introuvable')
    return row
  }

  function getNotification(identity, id) {
    return rowToNotification(ownNotification(identity, id))
  }

  function listNotifications(identity, query = {}) {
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
    const row = ownNotification(identity, id)
    const at = iso()
    const readAt = clean.read === undefined ? row.read_at : (clean.read ? (row.read_at || at) : null)
    const dismissedAt = clean.dismissed === undefined ? row.dismissed_at : (clean.dismissed ? (row.dismissed_at || at) : null)
    store.run('UPDATE notifications SET read_at = ?, dismissed_at = ? WHERE id = ?', [readAt, dismissedAt, id])
    const updated = rowToNotification(store.get('SELECT rowid AS _rowid, * FROM notifications WHERE id = ?', [id]))
    emitNotification(updated, 'notification.updated', row.key_id)
    if (clean.read === true && !row.read_at) dispatchWebhooks(row.key_id, 'notification.read', updated)
    if (clean.dismissed === true && !row.dismissed_at) dispatchWebhooks(row.key_id, 'notification.dismissed', updated)
    return updated
  }

  function readAll(identity) {
    const at = iso()
    const res = identity.isAdmin
      ? store.run('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND dismissed_at IS NULL', [at])
      : store.run('UPDATE notifications SET read_at = ? WHERE key_id = ? AND read_at IS NULL AND dismissed_at IS NULL', [at, identity.id])
    const updated = Number(res.changes || 0)
    emitRaw(identity.isAdmin ? undefined : identity.id, 'notifications.read_all', { updated })
    return { updated }
  }

  function stats(identity) {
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
    const ticket = randomToken(24)
    const expiresMs = now().getTime() + 60_000
    issued.set(ticket, {
      identity: {
        kind: identity.kind, id: identity.id, isAdmin: identity.isAdmin,
        planId: identity.planId, scopes: [...identity.scopes]
      },
      expires: expiresMs
    })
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
    return record.identity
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
    if (!identity.plan.features.webhooks) {
      throw new AppError(403, 'plan_feature_locked', 'Les webhooks exigent le plan Pro ou supérieur', {
        feature: 'webhooks', current_plan: identity.planId, required_plan: 'pro'
      })
    }
    const clean = validateWebhookCreate(input)
    const id = 'whk_' + randomUUID().replace(/-/g, '')
    const secret = generateWebhookSecret()
    store.run(
      'INSERT INTO webhooks (id, key_id, url, secret, events, description, active, created_at) VALUES (?,?,?,?,?,?,1,?)',
      [id, scopeKey(identity), clean.url, secret, JSON.stringify(clean.events), clean.description, iso()]
    )
    return webhookPublic(store.get('SELECT * FROM webhooks WHERE id = ?', [id]), true)
  }

  function listWebhooks(identity) {
    const rows = identity.isAdmin
      ? store.all('SELECT * FROM webhooks ORDER BY created_at DESC')
      : store.all('SELECT * FROM webhooks WHERE key_id = ? ORDER BY created_at DESC', [identity.id])
    return rows.map(r => webhookPublic(r, false))
  }

  function deleteWebhook(identity, id) {
    const row = store.get('SELECT * FROM webhooks WHERE id = ?', [id])
    if (!row || (!identity.isAdmin && row.key_id !== identity.id)) throw new AppError(404, 'not_found', 'Webhook introuvable')
    store.run('DELETE FROM webhooks WHERE id = ?', [id])
    return { id, deleted: true }
  }

  function dispatchWebhooks(keyId, event, notification) {
    const rows = store.all('SELECT * FROM webhooks WHERE key_id = ? AND active = 1', [keyId])
    for (const row of rows) {
      const events = parseJson(row.events, [])
      if (!events.includes(event) && !events.includes('*')) continue
      const task = deliverWebhook(row, event, notification).catch(error => {
        if (!quiet) console.error('webhook delivery error', error)
      }).finally(() => pendingWebhooks.delete(task))
      pendingWebhooks.add(task)
    }
  }

  async function deliverWebhook(row, event, notification) {
    const deliveryId = 'dlv_' + randomUUID().replace(/-/g, '')
    const raw = JSON.stringify({
      id: 'evt_' + randomUUID().replace(/-/g, ''),
      event,
      created_at: iso(),
      notification
    })
    const timestamp = Math.floor(now().getTime() / 1000)
    const signature = signWebhook(row.secret, timestamp, raw)
    for (let attempt = 1; attempt <= 2; attempt++) {
      let status = 'failed'
      let code = null
      let errText = null
      try {
        const response = await fetchImpl(row.url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(4000),
          headers: {
            'content-type': 'application/json',
            'user-agent': `WHISPER-ECHO/${VERSION}`,
            'x-whisper-event': event,
            'x-whisper-delivery': deliveryId,
            'x-whisper-signature': signature
          },
          body: raw
        })
        code = response.status
        status = response.ok ? 'delivered' : 'failed'
        if (status === 'delivered') {
          store.run('INSERT INTO webhook_deliveries (webhook_id, notification_id, event, status, attempt, response_code, error, created_at) VALUES (?,?,?,?,?,?,?,?)',
            [row.id, notification.id, event, status, attempt, code, null, iso()])
          return
        }
      } catch (error) {
        errText = error?.name === 'TimeoutError' ? 'timeout' : (error?.message || 'network_error')
      }
      store.run('INSERT INTO webhook_deliveries (webhook_id, notification_id, event, status, attempt, response_code, error, created_at) VALUES (?,?,?,?,?,?,?,?)',
        [row.id, notification.id, event, status, attempt, code, errText, iso()])
      if (attempt === 1) await new Promise(resolve => setTimeout(resolve, 250))
    }
  }

  async function whenIdle() {
    while (pendingWebhooks.size) {
      await Promise.allSettled([...pendingWebhooks])
    }
  }

  // ------------------------------------------------------------------- chat
  async function chat(identity, message) {
    const record = await modules.chatbot()
    const ctx = {
      version: VERSION,
      now: () => iso(),
      status() {
        const u = usageFor(identity)
        const s = stats(identity)
        return { plan: identity.planId, period: u.period, used: u.used, limit: u.limit, remaining: u.remaining, unread: s.unread, total: s.total }
      },
      list(query = {}) { return listNotifications(identity, query) },
      stats() { return stats(identity) },
      create(input) { return createNotification(identity, { ...input, source: input.source || 'chat' }, {}) },
      update(id, patch) { return updateNotification(identity, id, patch) },
      find(prefix) {
        if (typeof prefix !== 'string' || prefix.length < 3) return null
        const { items } = listNotifications(identity, { limit: 100 })
        return items.find(n => n.id === prefix) || items.find(n => n.id.startsWith(prefix)) || null
      }
    }
    return record.module.handleMessage(message, ctx)
  }

  function close() {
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
    createKey, listKeys, revokeKey, changePlan,
    createNotification, listNotifications, getNotification, updateNotification, readAll, stats, pruneExpired,
    issueStreamTicket, consumeStreamTicket, subscribe,
    createWebhook, listWebhooks, deleteWebhook, whenIdle,
    chat,
    bootedAt,
    close,
    // exposed for tests and maintenance
    _store: store,
    _subscribers: subscribers
  }
}

export { ALL_SCOPES }
