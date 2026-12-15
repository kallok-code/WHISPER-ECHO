import { DatabaseSync } from 'node:sqlite'
import { migrateStore } from './migrations.mjs'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL,
  plan TEXT NOT NULL,
  scopes TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  muted_until TEXT
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'info',
  priority INTEGER NOT NULL DEFAULT 5,
  deep_link TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  read_at TEXT,
  dismissed_at TEXT,
  expires_at TEXT,
  idempotency_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_key_created ON notifications(key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_expiry ON notifications(expires_at) WHERE expires_at IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_idem
  ON notifications(key_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS usage (
  key_id TEXT NOT NULL,
  period TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, period)
);
CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  webhook_id TEXT NOT NULL,
  notification_id TEXT,
  event TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  response_code INTEGER,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deliveries_webhook ON webhook_deliveries(webhook_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deliveries_notification ON webhook_deliveries(notification_id);
CREATE TRIGGER IF NOT EXISTS prune_notification_receipts AFTER DELETE ON notifications
BEGIN
  DELETE FROM webhook_deliveries WHERE notification_id = OLD.id;
END;
CREATE TABLE IF NOT EXISTS webhook_outbox (
  delivery_id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  log_id INTEGER,
  due_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON webhook_outbox(due_ms);
CREATE INDEX IF NOT EXISTS idx_outbox_hook ON webhook_outbox(webhook_id);
CREATE INDEX IF NOT EXISTS idx_outbox_notification ON webhook_outbox(notification_id);
`

const MAX_STATEMENTS = 128
const MAX_SQL_LENGTH = 4096

export function openStore(path = ':memory:', { plans } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  // Cache local à la connexion, activé seulement après migration. Conserver le
  // texte exact, jamais les résultats. SQLite recompile si le schéma change.
  const idle = new Map()
  function execute(method, sql, params) {
    let statement = idle.get(sql)
    if (statement) {
      // Un appel réentrant ne doit pas réutiliser le curseur en cours.
      idle.delete(sql)
    } else {
      statement = db.prepare(sql)
      if (!store.migration || sql.length > MAX_SQL_LENGTH || !/^\s*(SELECT|INSERT|UPDATE|DELETE)\b/i.test(sql)) {
        return statement[method](...params)
      }
    }
    let result
    try {
      result = statement[method](...params)
    } catch (error) {
      // Abandonner la préparation sans jamais rejouer une écriture.
      statement.close?.()
      throw error
    }
    if (idle.has(sql)) {
      statement.close?.()
    } else {
      if (idle.size >= MAX_STATEMENTS) {
        const oldest = idle.keys().next().value
        idle.get(oldest).close?.()
        idle.delete(oldest)
      }
      idle.set(sql, statement)
    }
    return result
  }
  const run = (sql, params = []) => execute('run', sql, params)
  const get = (sql, params = []) => execute('get', sql, params)
  const all = (sql, params = []) => execute('all', sql, params)

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* nothing */ }
      throw error
    }
  }

  const store = {
    raw: db,
    run, get, all, tx,
    close() { idle.clear(); db.close() },
    ping: () => get('SELECT 1 AS ok').ok === 1
  }
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;')
    store.migration = migrateStore(store, SCHEMA, plans)
    if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;')
    return store
  } catch (error) {
    db.close()
    throw error
  }
}
