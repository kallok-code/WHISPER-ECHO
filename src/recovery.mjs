// Outil local sans serveur. Ne jamais ouvrir la copie avec createCore avant la quarantaine.
import { DatabaseSync, backup } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { closeSync, linkSync, lstatSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SCHEMA_VERSION } from './migrations.mjs'

class RecoveryError extends Error {
  constructor(code) { super(code); this.code = code }
}
function refused(code) { throw new RecoveryError(code) }
function sanitize(error) {
  if (error instanceof RecoveryError) return error
  return new RecoveryError(error?.code === 'EEXIST' ? 'destination_exists' : 'recovery_failed')
}

function local(value) {
  if (typeof value !== 'string' || !value.trim() || /^(?:file:|:memory:|[/\\]{2})/i.test(value) ||
      /(?:-wal|-shm|-journal)$/i.test(value)) refused('invalid_path')
  return resolve(value)
}

function ensureNew(path) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) refused('destination_exists')
  }
}

function reader(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) refused('invalid_source')
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; BEGIN')
    return db
  } catch (e) { db.close(); throw e }
}

const present = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
function inspect(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (![0, SCHEMA_VERSION].includes(version)) refused('unsupported_schema')
  if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') refused('integrity_failed')
  if (db.prepare('PRAGMA foreign_key_check').get()) refused('foreign_key_failed')
  const required = {
    api_keys: 'id,name,hash,prefix,status,created_at,last_used_at,revoked_at,muted_until,scopes,plan',
    notifications: 'id,key_id,source,created_at,title,body,level,priority,deep_link,tags,data,read_at,dismissed_at,idempotency_key' + (version ? ',expires_at' : ''),
    usage: 'key_id,period,count',
    webhooks: 'id,key_id,url,active,secret,events,description,created_at',
    webhook_deliveries: 'id,webhook_id,notification_id,event,status,attempt,response_code,error,created_at'
  }
  if (version === SCHEMA_VERSION) Object.assign(required, {
    webhook_outbox: 'delivery_id,webhook_id,notification_id,event,attempt,log_id,payload,due_ms',
    webhook_dead_letters: 'delivery_id,webhook_id,notification_id,event,payload,attempt,log_id,reason,parked_at',
    admin_audit: 'id,action,key_id,request_id,before_value,after_value,created_at'
  })
  if (present(db, 'api_key_grace')) required.api_key_grace = 'key_id,prefix,hash,valid_until'
  for (const [table, cols] of Object.entries(required)) {
    if (!present(db, table)) refused('unexpected_schema')
    db.prepare('SELECT ' + cols + ' FROM ' + table + ' LIMIT 0')
  }
  return { version, integrity: 'ok', foreignKeys: 'ok' }
}

export function verifyDatabase(source) {
  try {
    const db = reader(local(source))
    try { return inspect(db) } finally { db.close() }
  } catch (e) { throw sanitize(e) }
}

const queues = ['api_key_grace', 'webhook_outbox', 'webhook_dead_letters']
function assertQuarantine(db) {
  const pending = sql => Boolean(db.prepare('SELECT 1 FROM ' + sql + ' LIMIT 1').get())
  if (pending("api_keys WHERE status IS NOT 'revoked'") || pending('webhooks WHERE active IS NOT 0') ||
      pending("webhook_deliveries WHERE status='sending'") ||
      queues.some(table => present(db, table) && pending(table))) refused('quarantine_failed')
}

function quarantine(db) {
  const at = new Date().toISOString()
  const stats = {}
  db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE')
  try {
    // La copie brute reste intacte. Cette copie de reprise ne garde aucun travail à rejouer.
    for (const table of queues) {
      stats[table] = present(db, table) ? db.prepare('DELETE FROM ' + table).run().changes : 0
    }
    stats.uncertain = db.prepare("UPDATE webhook_deliveries SET status='unknown', error='interrupted' WHERE status='sending'").run().changes
    stats.disabled = db.prepare('UPDATE webhooks SET active=0 WHERE active IS NOT 0').run().changes
    if (present(db, 'admin_audit')) {
      const audit = db.prepare(`INSERT INTO admin_audit(action,key_id,request_id,before_value,after_value,created_at)
        VALUES ('revoke',?,?,'active','revoked',?)`)
      for (const { id } of db.prepare("SELECT id FROM api_keys WHERE status='active'").all()) {
        audit.run(id, randomUUID(), at)
      }
    }
    stats.revoked = db.prepare("UPDATE api_keys SET status='revoked', revoked_at=? WHERE status IS NOT 'revoked'").run(at).changes
    assertQuarantine(db)
    db.exec('COMMIT')
    return stats
  } catch (e) { if (db.isTransaction) db.exec('ROLLBACK'); throw e }
}

async function copy(source, destination, restore) {
  let dir
  try {
    const from = local(source), to = local(destination)
    ensureNew(to)
    dir = mkdtempSync(join(dirname(to), '.whisper-copy-'))
    const staged = join(dir, 'copy.sqlite')
    closeSync(openSync(staged, 'wx', 0o600))
    const db = reader(from)
    try {
      inspect(db) // fixe une vue cohérente avant la copie de la base et de son WAL
      await backup(db, staged)
    } finally { db.close() }

    const dest = new DatabaseSync(staged)
    let counts
    try {
      dest.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
      if (dest.prepare('PRAGMA journal_mode=DELETE').get().journal_mode !== 'delete') refused('journal_failed')
      inspect(dest)
      if (restore) counts = quarantine(dest)
    } finally { dest.close() }

    const check = reader(staged)
    let report
    try {
      report = inspect(check)
      if (restore) assertQuarantine(check)
    } finally { check.close() }
    ensureNew(to)
    // Même volume. Un lien physique échoue si la cible apparaît entre le contrôle et la publication.
    linkSync(staged, to)
    return { operation: restore ? 'restore' : 'backup', ...report, quarantined: restore, ...(restore ? { counts } : {}) }
  } catch (e) { throw sanitize(e) }
  finally {
    if (dir) {
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 4 }) }
      catch { refused('staging_cleanup_failed') }
    }
  }
}

export const backupDatabase = (source, destination) => copy(source, destination, false)
export const restoreDatabase = (source, destination) => copy(source, destination, true)

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, source, destination] = process.argv.slice(2)
    const operations = { verify: verifyDatabase, backup: backupDatabase, restore: restoreDatabase }
    if (!Object.hasOwn(operations, command) || process.argv.length !== (command === 'verify' ? 4 : 5)) refused('usage')
    console.log(JSON.stringify(await operations[command](source, destination)))
  } catch (e) {
    console.error(JSON.stringify({ error: sanitize(e).code }))
    process.exitCode = 1
  }
}
