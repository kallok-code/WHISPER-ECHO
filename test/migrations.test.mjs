import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore } from '../src/store.mjs'
import { createDeadLetters } from '../src/dead-letter.mjs'
import { createAdminAudit } from '../src/admin-audit.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whisper-schema-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  return join(dir, 'data.sqlite')
}

function withDb(file, action) {
  const db = new DatabaseSync(file)
  try { return action(db) } finally { db.close() }
}

function read(file, action) {
  const store = openStore(file)
  try { return action(store) } finally { store.close() }
}

// Les cinq tables d'origine sont définies ici indépendamment du schéma à tester.
const LEGACY = `
CREATE TABLE api_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL, plan TEXT NOT NULL, scopes TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT, muted_until TEXT);
CREATE TABLE notifications (id TEXT PRIMARY KEY, key_id TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', level TEXT NOT NULL DEFAULT 'info', priority INTEGER NOT NULL DEFAULT 5,
  deep_link TEXT, tags TEXT NOT NULL DEFAULT '[]', data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL,
  read_at TEXT, dismissed_at TEXT, expires_at TEXT, idempotency_key TEXT);
CREATE UNIQUE INDEX idx_notifications_idem ON notifications(key_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE usage (key_id TEXT NOT NULL, period TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(key_id,period));
CREATE TABLE webhooks (id TEXT PRIMARY KEY, key_id TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL, events TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE webhook_deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT, webhook_id TEXT NOT NULL, notification_id TEXT,
  event TEXT NOT NULL, status TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, response_code INTEGER, error TEXT, created_at TEXT NOT NULL);
INSERT INTO api_keys(id,name,prefix,hash,plan,scopes,created_at) VALUES
  ('k','lab','prefix','synthetic','pro','[]','2024-01-01T00:00:00.000Z');
INSERT INTO usage VALUES('k','2024-02',149);
INSERT INTO notifications(id,key_id,source,title,created_at,expires_at,idempotency_key) VALUES
  ('a','k','lab','Écho ancien','2024-02-01T08:15:12.347Z',NULL,'stable'),
  ('b','removed','lab','Inconnue','2024-02-01T08:15:12.347Z','','other'),
  ('c','k','lab','Explicite','2024-02-01T08:15:12.347Z','2024-02-03T00:00:00.000Z','third');
INSERT INTO webhooks(id,key_id,url,secret,events,created_at) VALUES
  ('w','k','https://receiver.invalid','synthetic','["*"]','2024-01-01T00:00:00.000Z');
INSERT INTO webhook_deliveries(webhook_id,notification_id,event,status,created_at)
  VALUES ('w','a','notification.created','delivered','2024-02-01T08:15:13.000Z');
`

test('Migration 1.1.2 — horodatage historique, délai de repli, quota et réouverture', t => {
  const file = fixture(t)
  withDb(file, db => db.exec(LEGACY))
  for (const atFirstOpen of [true, false]) read(file, s => {
    assert.equal(s.get('PRAGMA user_version').user_version, 1)
    assert.equal(s.migration.backfilled, atFirstOpen ? 2 : 0)
    assert.equal(s.migration.fallback, atFirstOpen ? 1 : 0)
    assert.deepEqual(s.all('SELECT expires_at FROM notifications ORDER BY id').map(r => r.expires_at),
      ['2024-03-02T08:15:12.347Z', '2024-02-08T08:15:12.347Z', '2024-02-03T00:00:00.000Z'])
    assert.equal(s.get('SELECT count FROM usage').count, 149)
    assert.equal(s.get("SELECT title FROM notifications WHERE idempotency_key='stable'").title, 'Écho ancien')
    assert.equal(s.get('SELECT status FROM webhook_deliveries').status, 'delivered')
    assert.equal(s.get('PRAGMA integrity_check').integrity_check, 'ok')
    assert.deepEqual(s.all('PRAGMA foreign_key_check'), [])
    s.run("UPDATE api_keys SET plan='premium'")
  })
})

test('Migration RC3 — file, échecs, audit et tables complémentaires conservés', t => {
  const file = fixture(t)
  withDb(file, db => db.exec(LEGACY))
  read(file, s => {
    createDeadLetters(s)
    const record = createAdminAudit(s)
    s.tx(() => record({ action: 'create', keyId: 'key_' + 'b'.repeat(32), before: null, after: 'free', at: '2024-01-01T00:00:00.000Z' }))
    s.raw.exec(`INSERT INTO webhook_outbox VALUES ('out','w','a','notification.created','x',0,NULL,100);
      INSERT INTO webhook_dead_letters VALUES ('dead','w','a','notification.read','y',2,12,'timeout','2024-02-01T08:20:00Z');
      CREATE TABLE extension(value TEXT);
      INSERT INTO extension VALUES ('conservé');
      PRAGMA user_version=0;`)
  })
  read(file, s => {
    assert.equal(s.get('PRAGMA user_version').user_version, 1)
    assert.equal(s.get('SELECT count FROM usage').count, 149)
    assert.equal(s.get('SELECT payload FROM webhook_outbox').payload, 'x')
    assert.equal(s.get('SELECT payload FROM webhook_dead_letters').payload, 'y')
    assert.equal(s.get('SELECT action FROM admin_audit').action, 'create')
    assert.equal(s.get('SELECT value FROM extension').value, 'conservé')
  })
})

test('Migration — refus du schéma futur sans écriture ni activation du WAL', t => {
  const file = fixture(t)
  withDb(file, db => db.exec('PRAGMA user_version=42; CREATE TABLE future(id TEXT);'))
  assert.throws(() => read(file, () => {}), /version.*42/i)
  withDb(file, db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 42)
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete')
    assert.equal(db.prepare('SELECT count(*) AS n FROM sqlite_schema').get().n, 1)
  })
})

test('Migration — date incohérente, annulation de toutes les écritures, reprise après correction', t => {
  const file = fixture(t)
  withDb(file, db => db.exec(LEGACY + "UPDATE notifications SET created_at='2024-02-31T10:00:00Z' WHERE id='b'"))
  assert.throws(() => read(file, () => {}), /created_at/)
  withDb(file, db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0)
    assert.equal(db.prepare("SELECT expires_at FROM notifications WHERE id='a'").get().expires_at, null)
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='webhook_outbox'").get(), undefined)
    db.exec("UPDATE notifications SET created_at='2024-02-01T08:15:12Z' WHERE id='b'")
  })
  read(file, s => assert.equal(s.migration.backfilled, 2))
})

test('Migration — une base étrangère ou incomplète ne devient pas une base WHISPER', t => {
  const file = fixture(t)
  withDb(file, db => db.exec('CREATE TABLE usage(id INTEGER);'))
  assert.throws(() => read(file, () => {}), /schéma/i)
  withDb(file, db => assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0))
})

test('Migration — fenêtre de forfait avant et après rotation, 513 échéances sur trois lots', t => {
  const file = fixture(t)
  const key = 'key_' + 'a'.repeat(32)
  withDb(file, db => db.exec(LEGACY))
  read(file, s => s.tx(() => {
    s.run("UPDATE api_keys SET id = ?, plan = 'premium'", [key])
    s.run('DELETE FROM notifications')
    const record = createAdminAudit(s)
    record({ action: 'create', keyId: key, before: null, after: 'free', at: '2024-01-01T00:00:00Z' })
    record({ action: 'plan', keyId: key, before: 'free', after: 'pro', at: '2024-01-20T00:00:00Z' })
    record({ action: 'rotate', keyId: key, before: 'active', after: 'active', at: '2024-01-30T00:00:00Z' })
    record({ action: 'plan', keyId: key, before: 'pro', after: 'premium', at: '2024-02-15T00:00:00Z' })
    s.run(`WITH RECURSIVE series(v) AS (VALUES(-1) UNION ALL SELECT v+1 FROM series WHERE v<511)
      INSERT INTO notifications(rowid,id,key_id,source,title,created_at)
      SELECT v,'n'||v,?,'lab','série','2024-02-01T08:15:12.347Z' FROM series`, [key])
    s.raw.exec('PRAGMA user_version = 0')
  }))
  read(file, s => {
    assert.equal(s.migration.backfilled, 513)
    assert.equal(s.migration.fallback, 0)
    assert.equal(s.get("SELECT COUNT(*) n FROM notifications WHERE expires_at = '2024-03-02T08:15:12.347Z'").n, 513)
    assert.equal(s.get('SELECT COUNT(*) n FROM admin_audit').n, 4)
  })
})

test('Migration — ancien journal RC3 préservé et rotation acceptée après conversion', t => {
  const file = fixture(t)
  const key = 'key_' + 'b'.repeat(32)
  withDb(file, db => {
    db.exec(LEGACY)
    db.exec(`CREATE TABLE admin_audit (
      id INTEGER PRIMARY KEY, action TEXT NOT NULL CHECK(action IN ('create','plan','revoke')),
      key_id TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, before_value TEXT, after_value TEXT, created_at TEXT NOT NULL
    ) STRICT`)
    db.prepare(`INSERT INTO admin_audit VALUES(37,'create',?,'a1234567-1234-4234-b234-123456789012',NULL,'pro','2024-01-02T00:00:00.000Z')`).run(key)
  })
  read(file, s => {
    const record = createAdminAudit(s)
    s.tx(() => record({ action: 'rotate', keyId: key, before: 'active', after: 'active', at: '2024-02-01T00:00:00Z' }))
    assert.deepEqual(s.all('SELECT id, action FROM admin_audit ORDER BY id').map(r => [r.id,r.action]), [[37, 'create'], [38, 'rotate']])
    assert.throws(() => s.run('DELETE FROM admin_audit'), /append-only/)
  })
})

test('Migration — colonne historique absente, réparation sans réécrire les échéances suivantes', t => {
  const file = fixture(t)
  withDb(file, db => db.exec(LEGACY + 'ALTER TABLE notifications DROP COLUMN expires_at'))
  read(file, s => {
    assert.equal(s.migration.backfilled, 3)
    assert.equal(s.get("SELECT expires_at FROM notifications WHERE id = 'a'").expires_at, '2024-03-02T08:15:12.347Z')
    assert.throws(() => s.run("UPDATE notifications SET idempotency_key = 'stable' WHERE id='c'"), /UNIQUE/)
  })
})

test('Migration — schéma courant incomplet détecté avant utilisation', t => {
  const file = fixture(t)
  withDb(file, db => db.exec(LEGACY + 'PRAGMA user_version=1'))
  assert.throws(() => read(file, () => {}), /Schéma WHISPER incompatible/)
  withDb(file, db => assert.equal(db.prepare("SELECT expires_at FROM notifications WHERE id='a'").get().expires_at, null))
})
