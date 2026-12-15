import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createCore } from '../src/core.mjs'
import { backupDatabase, restoreDatabase, verifyDatabase } from '../src/recovery.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whisper-recovery-'))
  const live = join(dir, 'source.db'), copy = join(dir, 'copy.db'), restored = join(dir, 'restored.db')
  const core = createCore({ dbPath: live, adminKey: 'admin-fixture' })
  t.after(() => {
    core.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const key = core.createKey({ name: 'privé-fixture', plan: 'pro' })
  const owner = core.resolveIdentity(key.token).identity
  const first = core.createNotification(owner, { title: 'privé-fixture' }).notification
  return { live, copy, restored, core, key, owner, first }
}

test('Sauvegarde — WAL actif, uniquement les écritures validées et copie autonome', async t => {
  const { live, copy, core, owner, first } = fixture(t)
  assert.ok(statSync(live + '-wal').size > 0)
  core.store.raw.exec('BEGIN IMMEDIATE')
  try {
    core.store.run('DELETE FROM notifications')
    const info = await backupDatabase(live, copy)
    assert.equal(info.integrity, 'ok')
    assert.equal(info.foreignKeys, 'ok')
    assert.equal(info.quarantined, false)
    assert.ok([0, 1].includes(info.version))
  } finally { core.store.raw.exec('ROLLBACK') }
  core.createNotification(owner, { title: 'après' })
  assert.equal(core.stats(owner).total, 2)
  const archive = new DatabaseSync(copy, { readOnly: true })
  try {
    assert.deepEqual(archive.prepare('SELECT id FROM notifications').all().map(r => r.id), [first.id])
    assert.equal(archive.prepare('SELECT count FROM usage').get().count, 1)
    assert.equal(archive.prepare('PRAGMA journal_mode').get().journal_mode, 'delete')
  } finally { archive.close() }
  for (const suffix of ['-wal','-shm','-journal']) assert.equal(existsSync(copy + suffix), false)
})

test('Restauration — secrets neutralisés, historique conservé, aucune livraison à la reprise', async t => {
  const { live, copy, restored, core, key, first } = fixture(t)
  const { store } = core
  const next = core.rotateKey(key.key.id, 300)
  assert.ok(core.resolveIdentity(key.token).identity)
  assert.ok(core.resolveIdentity(next.token).identity)
  const now = new Date().toISOString()
  // Données préparées directement pour maintenir deux files non vides sans réseau.
  store.run(`INSERT INTO webhooks(id,key_id,url,secret,events,created_at)
    VALUES('test',?,'https://example.test/hook','privé-fixture','["*"]',?)`, [key.key.id, now])
  store.run(`INSERT INTO webhook_deliveries(webhook_id,notification_id,event,status,created_at)
    VALUES('test',?,'notification.created','sending',?)`, [first.id, now])
  store.run(`INSERT INTO webhook_outbox(delivery_id,webhook_id,notification_id,event,payload,due_ms)
    VALUES('job','test',?,'notification.created','{}',?)`, [first.id, Date.now()+600000])
  store.run(`INSERT INTO webhook_dead_letters(delivery_id,webhook_id,notification_id,event,payload,attempt,log_id,reason,parked_at)
    VALUES('old','test',?,'notification.created','{}',2,1,'timeout',?)`, [first.id, now])
  await backupDatabase(live, copy)
  const bytes = readFileSync(copy)
  const info = await restoreDatabase(copy, restored)
  assert.equal(info.quarantined, true)
  assert.deepEqual(info.counts, { api_key_grace: 1, webhook_outbox: 1, webhook_dead_letters: 1,
    uncertain: 1, disabled: 1, revoked: 1 })
  assert.doesNotMatch(JSON.stringify(info), /privé-fixture|https|wsk_|ntf_|key_[a-f0-9]{32}/)
  assert.deepEqual(readFileSync(copy), bytes)
  assert.equal(store.get('SELECT active FROM webhooks').active, 1)
  assert.equal(store.get('SELECT count(*) AS n FROM api_key_grace').n, 1)
  assert.ok(core.resolveIdentity(next.token).identity)
  const isolated = createCore({ dbPath: restored, adminKey: 'admin-reprise' })
  try {
    const db = isolated.store
    assert.equal(isolated.resolveIdentity(key.token).identity, undefined)
    assert.equal(isolated.resolveIdentity(next.token).identity, undefined)
    assert.equal(db.get('SELECT status FROM api_keys').status, 'revoked')
    assert.equal(db.get('SELECT active FROM webhooks').active, 0)
    for (const tab of ['webhook_outbox','webhook_dead_letters','api_key_grace']) {
      assert.equal(db.get('SELECT count(*) AS n FROM ' + tab).n, 0)
    }
    assert.equal(db.get('SELECT status FROM webhook_deliveries').status, 'unknown')
    assert.equal(db.get("SELECT COUNT(*) AS n FROM admin_audit WHERE action='revoke'").n, 1)
    assert.equal(isolated.getNotification(isolated.adminIdentity(), first.id).title,'privé-fixture')
    const fresh = isolated.createKey({ name:'nouvelle' })
    const user = isolated.resolveIdentity(fresh.token).identity
    assert.equal(isolated.stats(user).total, 0)
    assert.equal(isolated.createNotification(user, { title: 'Reprise' }).status, 201)
    await isolated.whenIdle()
    assert.equal(db.get('SELECT count(*) AS n FROM webhook_deliveries').n, 1)
  } finally { isolated.close() }
})

test('Reprise — refus des collisions, des fichiers compagnons et des sources absentes', async t => {
  const { live, copy, restored } = fixture(t)
  writeFileSync(copy, 'fichier à préserver')
  writeFileSync(restored + '-wal', 'journal à préserver')
  for (const op of [backupDatabase, restoreDatabase]) {
    for (const path of [live, copy, restored]) await assert.rejects(op(live, path), { code: 'destination_exists' })
    await assert.rejects(op(live + '.absent', copy + '.neuf'), { code: 'invalid_source' })
  }
  assert.equal(readFileSync(copy, 'utf8'), 'fichier à préserver')
  assert.equal(readFileSync(restored + '-wal', 'utf8'), 'journal à préserver')
  assert.equal(existsSync(restored), false)
  assert.equal(existsSync(live + '.absent'), false)
  assert.equal(verifyDatabase(live).integrity, 'ok')
})

test('Restauration — format historique avant migration, sans colonne expires_at ni files', async t => {
  const { live, copy, restored, core, first } = fixture(t)
  core.store.raw.exec(`PRAGMA user_version=0;
    DROP TABLE webhook_outbox;
    DROP TABLE webhook_dead_letters;
    DROP TABLE admin_audit;
    DROP TRIGGER clear_inactive_grace;
    DROP TABLE api_key_grace;
    DROP INDEX idx_notifications_expiry;
    ALTER TABLE notifications DROP COLUMN expires_at;`)
  assert.equal((await backupDatabase(live, copy)).version, 0)
  assert.equal((await restoreDatabase(copy, restored)).version, 0)
  const migrated = createCore({dbPath: restored, adminKey:'admin-test'})
  try {
    assert.equal(migrated.store.get('PRAGMA user_version').user_version, 1)
    assert.equal(migrated.store.get('SELECT status FROM api_keys').status, 'revoked')
    assert.ok(migrated.getNotification(migrated.adminIdentity(), first.id).expires_at)
  } finally { migrated.close() }
  assert.equal(verifyDatabase(copy).version, 0)
})

test('Reprise — deux publications simultanées, une seule destination neuve', async t => {
  const { live, copy } = fixture(t)
  const results = await Promise.allSettled([backupDatabase(live, copy), backupDatabase(live, copy)])
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(results.find(x => x.status === 'rejected').reason.code, 'destination_exists')
  assert.equal(verifyDatabase(copy).foreignKeys, 'ok')
})

test('Restauration — annulation complète si la révocation reste sans effet', async t => {
  const { live, copy, restored, core, key } = fixture(t)
  core.store.raw.exec(`CREATE TRIGGER ignore_test_revocation BEFORE UPDATE OF status ON api_keys
    BEGIN SELECT RAISE(IGNORE); END`)
  await backupDatabase(live, copy)
  await assert.rejects(restoreDatabase(copy, restored), { code: 'quarantine_failed' })
  assert.equal(existsSync(restored), false)
  assert.ok(core.resolveIdentity(key.token).identity)
  assert.equal(verifyDatabase(copy).integrity, 'ok')
})

test('Reprise — intégrité SQLite, clés étrangères, formats 0 et 1 uniquement', async t => {
  const { live, copy, restored, core } = fixture(t)
  const db = core.store.raw
  for (const v of [0,1]) {
    db.exec('PRAGMA user_version=' + v)
    assert.equal(verifyDatabase(live).version, v)
  }
  db.exec('PRAGMA user_version=2')
  await assert.rejects(backupDatabase(live, copy), { code: 'unsupported_schema' })
  await assert.rejects(restoreDatabase(live, restored), { code: 'unsupported_schema' })
  db.exec(`PRAGMA user_version=1; PRAGMA foreign_keys=OFF;
    INSERT INTO webhook_outbox(delivery_id,webhook_id,notification_id,event,payload,due_ms)
    VALUES('err','absent','absent','test','{}',0); PRAGMA foreign_keys=ON;`)
  await assert.rejects(restoreDatabase(live, restored), { code: 'foreign_key_failed' })
  assert.equal(existsSync(restored), false)
  assert.equal(existsSync(copy), false)
  writeFileSync(copy, 'privé-fixture')
  await assert.rejects(restoreDatabase(copy, restored), { code: 'recovery_failed' })
  assert.equal(existsSync(restored), false)
})

test('Reprise — CLI expurgée en cas de succès et de refus', t => {
  const { live, copy, restored } = fixture(t)
  const cli = fileURLToPath(new URL('../src/recovery.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, ['--no-warnings', cli, ...args], {encoding:'utf8', timeout:10000})
  for (const args of [['backup',live,copy], ['verify',copy], ['restore',copy,restored]]) {
    const result = run(...args)
    assert.equal(result.status, 0)
    assert.equal(JSON.parse(result.stdout).integrity, 'ok')
    assert.equal(result.stderr, '')
    assert.doesNotMatch(result.stdout, /whisper-recovery-|privé-fixture|wsk_|ntf_/)
  }
  const failed = run('restore',copy,restored)
  assert.equal(failed.status, 1)
  assert.equal(failed.stdout, '')
  assert.deepEqual(JSON.parse(failed.stderr), { error: 'destination_exists' })
})
