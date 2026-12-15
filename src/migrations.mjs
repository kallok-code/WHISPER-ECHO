import { createAdminAudit } from './admin-audit.mjs'
import { createDeadLetters } from './dead-letter.mjs'
import { loadPlans } from './plans.mjs'

// La numérotation du format SQLite est indépendante de la version du logiciel.
export const SCHEMA_VERSION = 1
const BASE = {
  api_keys: 'id name prefix hash plan scopes status created_at last_used_at revoked_at muted_until',
  notifications: 'id key_id source title body level priority deep_link tags data created_at read_at dismissed_at idempotency_key',
  usage: 'key_id period count',
  webhooks: 'id key_id url secret events description active created_at',
  webhook_deliveries: 'id webhook_id notification_id event status attempt response_code error created_at'
}
const EXTRAS = {
  webhook_outbox: 'delivery_id webhook_id notification_id event payload attempt log_id due_ms',
  webhook_dead_letters: 'delivery_id webhook_id notification_id event payload attempt log_id reason parked_at',
  admin_audit: 'id action key_id request_id before_value after_value created_at'
}
const PRIMARY_KEYS = { usage: 'key_id period', webhook_outbox: 'delivery_id', webhook_dead_letters: 'delivery_id' }

function inspect(store, current) {
  const tables = new Set(store.all("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").map(r => r.name))
  if (!current && !tables.size && !store.get("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1")) return
  for (const [name, required] of Object.entries({ ...BASE, ...EXTRAS })) {
    if (!current && !tables.has(name) && Object.hasOwn(EXTRAS, name)) continue
    const columns = store.all('SELECT name, pk FROM pragma_table_info(?)', [name])
    const keys = columns.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name)
    const expected = PRIMARY_KEYS[name] ?? 'id'
    if (!tables.has(name) || keys.join(' ') !== expected || required.split(' ').some(field => !columns.some(c => c.name === field))) {
      throw new Error(`Schéma WHISPER incompatible : ${name}`)
    }
    if (name === 'notifications' && !columns.some(c => c.name === 'expires_at')) {
      if (current) throw new Error('Schéma WHISPER incompatible : expires_at')
      store.raw.exec('ALTER TABLE notifications ADD COLUMN expires_at TEXT')
    }
  }
}

function expiry(created, days) {
  // Les versions historiques produisent des dates UTC ISO avec ou sans millisecondes.
  const time = Date.parse(created)
  if (typeof created !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(created) ||
      !Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== created.slice(0, 19)) {
    throw new Error('Migration interrompue : horodatage created_at invalide')
  }
  return new Date(time + days * 86400000).toISOString()
}

function backfill(store, plans) {
  const select = store.raw.prepare(`SELECT n.rowid AS seq, n.key_id, n.created_at, k.plan
    FROM notifications n LEFT JOIN api_keys k ON k.id = n.key_id
    WHERE n.rowid >= ? AND (n.expires_at IS NULL OR trim(n.expires_at) = '')
    ORDER BY n.rowid LIMIT 256`)
  select.setReadBigInts(true)
  const history = store.raw.prepare(`SELECT after_value AS plan FROM admin_audit
    WHERE key_id = ? AND action IN ('create','plan') AND created_at <= ?
    ORDER BY created_at DESC, id DESC LIMIT 1`)
  const later = store.raw.prepare(`SELECT before_value AS plan FROM admin_audit
    WHERE key_id = ? AND action = 'plan' AND created_at > ?
    ORDER BY created_at, id LIMIT 1`)
  const update = store.raw.prepare('UPDATE notifications SET expires_at = ? WHERE rowid = ?')
  let next = -(1n << 63n)
  let backfilled = 0
  let fallback = 0
  for (;;) {
    const batch = select.all(next)
    if (!batch.length) break
    for (const row of batch) {
      const key = row.key_id
      const plan = key === 'admin' ? 'premium' :
        history.get(key, row.created_at)?.plan ?? later.get(key, row.created_at)?.plan ?? row.plan
      let days = Object.hasOwn(plans.plans, plan) ? plans.plans[plan].retention_days : null
      if (days == null) {
        days = Math.min(7, plans.plans.free?.retention_days ?? 7)
        fallback++
      }
      if (!Number.isSafeInteger(days) || days < 1) throw new Error('Rétention de migration incorrecte')
      const result = update.run(expiry(row.created_at, days), row.seq)
      if (result.changes !== 1) throw new Error('Migration incomplète des échéances')
      next = row.seq + 1n
      backfilled++
    }
    if (batch.length < 256 || next >= 1n << 63n) break
  }
  return { backfilled, fallback }
}

export function migrateStore(store, schema, plans) {
  return store.tx(() => {
    const from = store.get('PRAGMA user_version').user_version
    if (from < 0 || from > SCHEMA_VERSION) throw new Error(`Version du schéma WHISPER non prise en charge : ${from}`)
    const report = { from, to: SCHEMA_VERSION, backfilled: 0, fallback: 0 }
    if (from === SCHEMA_VERSION) {
      inspect(store, true)
      return report
    }
    inspect(store, false)
    store.raw.exec(schema)
    plans ??= loadPlans()
    createAdminAudit(store, plans)
    createDeadLetters(store)
    Object.assign(report, backfill(store, plans))
    inspect(store, true)
    if (store.get('PRAGMA foreign_key_check')) throw new Error('Référence SQLite invalide pendant la migration')
    store.raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    return report
  })
}
