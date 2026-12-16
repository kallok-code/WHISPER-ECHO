import { randomUUID } from 'node:crypto'
import { loadPlans } from './plans.mjs'

// Lecture locale par ordre d'ajout : SELECT * FROM admin_audit ORDER BY id.
// Aucune suppression en cascade. Les déclencheurs protègent des erreurs SQL,
// pas d'une personne capable de modifier le schéma ou le fichier SQLite.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS admin_audit (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('create', 'plan', 'revoke', 'rotate')),
  key_id TEXT NOT NULL CHECK (length(key_id)=36 AND substr(key_id,1,4)='key_'),
  request_id TEXT NOT NULL UNIQUE CHECK (length(request_id)=36),
  before_value TEXT,
  after_value TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_admin_audit_key ON admin_audit(key_id, id);
CREATE TRIGGER IF NOT EXISTS admin_audit_no_update BEFORE UPDATE ON admin_audit
BEGIN SELECT RAISE(ABORT, 'admin_audit: append-only'); END;
CREATE TRIGGER IF NOT EXISTS admin_audit_no_delete BEFORE DELETE ON admin_audit
BEGIN SELECT RAISE(ABORT, 'admin_audit: append-only'); END;
-- REPLACE peut supprimer sans déclencher BEFORE DELETE dans SQLite.
CREATE TRIGGER IF NOT EXISTS admin_audit_no_replace BEFORE INSERT ON admin_audit
WHEN EXISTS (SELECT 1 FROM admin_audit WHERE id = NEW.id OR request_id = NEW.request_id)
BEGIN SELECT RAISE(ABORT, 'admin_audit: append-only'); END;
`

const KEY = /^key_[0-9a-f]{32}$/i
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function utc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return null
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return null
  const canonical = new Date(time).toISOString()
  return canonical.slice(0, 19) === value.slice(0, 19) ? canonical : null
}

/** Appeler record dans le même store.tx que la modification de la clé. */
export function createAdminAudit(store, plans = loadPlans()) {
  const states = new Set([null, 'active', 'revoked', ...Object.keys(plans.plans)])
  // La contrainte CHECK de la RC3 ne connaît pas encore la rotation.
  function ensureSchema() {
    const prior = store.get("SELECT sql FROM sqlite_schema WHERE type='table' AND name='admin_audit'")
    if (prior && !prior.sql.includes("'rotate'")) {
      const layout = store.all('PRAGMA table_info(admin_audit)').map(row => row.name).join(',')
      if (layout !== 'id,action,key_id,request_id,before_value,after_value,created_at') {
        throw new Error('Schéma de journal inconnu')
      }
      store.raw.exec('CREATE TEMP TABLE saved_receipts AS SELECT * FROM admin_audit; DROP TABLE admin_audit;')
      store.raw.exec(SCHEMA)
      store.raw.exec('INSERT INTO admin_audit SELECT * FROM temp.saved_receipts ORDER BY id; DROP TABLE temp.saved_receipts;')
    } else store.raw.exec(SCHEMA)
  }
  if (store.raw.isTransaction) ensureSchema()
  else store.tx(ensureSchema)

  function record({action, keyId, requestId = randomUUID(), before, after, at}) {
    const timestamp = utc(at)
    if (!['create', 'plan', 'revoke', 'rotate'].includes(action) ||
        typeof keyId !== 'string' || !KEY.test(keyId) ||
        typeof requestId !== 'string' || !UUID.test(requestId) ||
        !states.has(before) || !states.has(after) || !timestamp) {
      throw new TypeError('Entrée du journal administratif invalide')
    }
    store.run(
      'INSERT INTO admin_audit(action,key_id,request_id,before_value,after_value,created_at) VALUES(?,?,?,?,?,?)',
      [action, keyId, requestId, before, after, timestamp]
    )
  }

  return record
}
