import { AppError, ValidationError } from './errors.mjs'
import { generateApiKey, safeEqualHex } from './security.mjs'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS api_key_grace (
  key_id TEXT PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
  prefix TEXT NOT NULL,
  hash TEXT NOT NULL,
  valid_until TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_grace_prefix ON api_key_grace(prefix);
CREATE INDEX IF NOT EXISTS idx_grace_expiry ON api_key_grace(valid_until);
CREATE TRIGGER IF NOT EXISTS clear_inactive_grace AFTER UPDATE OF status ON api_keys
WHEN NEW.status <> 'active'
BEGIN
  DELETE FROM api_key_grace WHERE key_id = NEW.id;
END;
`

export function createRotation(store, now = () => new Date()) {
  store.raw.exec(SCHEMA)

  function clear(id) {
    return store.run('DELETE FROM api_key_grace WHERE key_id = ?', [id]).changes
  }

  function prune() {
    return store.run('DELETE FROM api_key_grace WHERE valid_until <= ?', [now().toISOString()]).changes
  }

  function lookupPrevious(prefix, hashHex) {
    if (typeof prefix !== 'string' || !/^[0-9a-f]{10}$/.test(prefix)) return null
    // L’échéance est exclusive, même si le nettoyage n’a pas encore eu lieu.
    // Le préfixe est un index, seule l’empreinte complète identifie le secret.
    const rows = store.all(`SELECT k.*, g.hash AS previous_hash
      FROM api_key_grace g JOIN api_keys k ON k.id = g.key_id
      WHERE g.prefix = ? AND g.valid_until > ? AND k.status = 'active'`,
      [prefix, now().toISOString()])
    for (const { previous_hash, ...active } of rows) {
      if (safeEqualHex(previous_hash, hashHex)) return active
    }
    return null
  }

  // Le préfixe public doit permettre de constater le remplacement dans la liste administrative.
  function freshKey() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = generateApiKey()
      const used = store.get(`SELECT 1 FROM api_keys WHERE prefix = ?
        UNION ALL SELECT 1 FROM api_key_grace WHERE prefix = ? LIMIT 1`, [next.prefix, next.prefix])
      if (!used) return next
    }
    throw new Error('Préfixe de clé indisponible')
  }

  function rotate(id, graceSeconds = 0, auditCallback) {
    if (!Number.isInteger(graceSeconds) || graceSeconds < 0 || graceSeconds > 300) {
      throw new ValidationError([{ field: 'grace_seconds', issue: 'entier de 0 à 300 requis' }])
    }
    if (typeof auditCallback !== 'function') throw new TypeError('Journal de rotation requis')
    return store.tx(() => {
      const old = store.get('SELECT prefix, hash, status FROM api_keys WHERE id = ?', [id])
      if (!old) throw new AppError(404, 'not_found', 'Clé introuvable')
      if (old.status !== 'active') throw new AppError(409, 'key_revoked', 'Clé inactive')

      const at = now()
      const until = graceSeconds ? new Date(at.getTime() + graceSeconds * 1000).toISOString() : null
      const next = freshKey()
      clear(id)
      if (until) {
        store.run('INSERT INTO api_key_grace(key_id, prefix, hash, valid_until) VALUES (?, ?, ?, ?)',
          [id, old.prefix, old.hash, until])
      }
      store.run('UPDATE api_keys SET prefix = ?, hash = ? WHERE id = ?', [next.prefix, next.hash, id])
      const result = auditCallback({ keyId: id, at: at.toISOString() })
      if (typeof result?.then === 'function') {
        Promise.resolve(result).catch(() => {})
        throw new TypeError('Le journal de rotation doit être synchrone')
      }
      return { token: next.token, previous_valid_until: until }
    })
  }

  return { rotate, lookupPrevious, clear, prune }
}
