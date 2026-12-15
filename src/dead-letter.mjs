// File locale des livraisons épuisées. La suppression de la source supprime aussi sa copie.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS webhook_dead_letters (
  delivery_id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  log_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  parked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dead_letters_notification ON webhook_dead_letters(notification_id);
CREATE INDEX IF NOT EXISTS idx_dead_letters_webhook ON webhook_dead_letters(webhook_id);
`

// Un message d'erreur libre pourrait contenir l'URL privée du destinataire.
const REASON = /^(?:failed|timeout|target_denied|network_error|interrupted|unknown|lease_expired|max_attempts|attempts_exhausted|retry_exhausted|exhausted|http_[1-5]\d\d)$/

export function createDeadLetters(store, now = () => new Date()) {
  store.raw.exec(SCHEMA)

  // L'appelant possède la transaction qui termine la tentative. Le bail doit encore
  // correspondre et seul le corps déjà enregistré peut être transféré.
  function park(job, reason, at = now()) {
    if (!store.raw.isTransaction) throw new Error('park exige une transaction SQLite active')
    if (!job?.delivery_id || job.log_id == null) return false
    const ref = [job.delivery_id, job.log_id]
    const safeReason = typeof reason === 'string' && REASON.test(reason) ? reason : 'failed'
    const result = store.run(`INSERT INTO webhook_dead_letters
      (delivery_id, webhook_id, notification_id, event, payload, attempt, log_id, reason, parked_at)
      SELECT delivery_id, webhook_id, notification_id, event, payload, attempt, log_id, ?, ?
      FROM webhook_outbox WHERE delivery_id = ? AND log_id = ?`,
      [safeReason, new Date(at).toISOString(), ...ref])
    if (!result.changes) return false
    const removed = store.run('DELETE FROM webhook_outbox WHERE delivery_id = ? AND log_id = ?', ref)
    if (removed.changes !== 1) throw new Error('Transfert de livraison incomplet')
    return true
  }

  // Une autorisation synchrone et explicite est requise à chaque remise en file.
  function replay(deliveryId, mayDeliver) {
    if (typeof deliveryId !== 'string' || !deliveryId || typeof mayDeliver !== 'function') return false
    return store.tx(() => {
      const hook = store.get(`SELECT w.key_id, w.url FROM webhook_dead_letters d
        JOIN webhooks w ON w.id = d.webhook_id AND w.active = 1
        JOIN notifications n ON n.id = d.notification_id AND n.key_id = w.key_id
        WHERE d.delivery_id = ? AND (n.expires_at IS NULL OR julianday(n.expires_at) > julianday(?))`,
        [deliveryId, new Date(now()).toISOString()])
      if (!hook || mayDeliver(hook.key_id, hook.url) !== true) return false
      const inserted = store.run(`INSERT INTO webhook_outbox
        (delivery_id, webhook_id, notification_id, event, payload, attempt, log_id, due_ms)
        SELECT delivery_id, webhook_id, notification_id, event, payload, 0, NULL, ?
        FROM webhook_dead_letters WHERE delivery_id = ?
        ON CONFLICT(delivery_id) DO NOTHING`, [Date.now(), deliveryId])
      if (!inserted.changes) return false
      const removed = store.run('DELETE FROM webhook_dead_letters WHERE delivery_id = ?', [deliveryId])
      if (removed.changes !== 1) throw new Error('Remise en file incomplète')
      return true
    })
  }

  function list() {
    return store.all(`SELECT delivery_id, webhook_id, notification_id, event, attempt, reason, parked_at
      FROM webhook_dead_letters ORDER BY parked_at, delivery_id`)
  }

  return { park, replay, list }
}
