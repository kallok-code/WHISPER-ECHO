import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCore } from '../src/core.mjs'

async function fixture(t, revoke, remaining) {
  const dir = await mkdtemp(join(tmpdir(), 'whisper-refresh-'))
  const dbPath = join(dir, 'shared.sqlite')
  const cores = []
  t.after(async () => {
    for (const core of cores) core.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  })
  cores.push(createCore({ dbPath }))
  cores.push(createCore({ dbPath }))
  const [client, admin] = cores
  const { token, key } = admin.createKey({
    name: 'test', scopes: ['notify:read', 'notify:write', 'stream']
  })
  const owner = client.resolveIdentity(token).identity
  const { notification } = client.createNotification(owner, { title: 'Témoin' })
  const { ticket } = client.issueStreamTicket(owner)
  assert.equal(client.getNotification(owner, notification.id).title, 'Témoin')

  if (revoke) admin.revokeKey(key.id)
  else {
    // Aucun point d'API de modification des portées. Simuler cette réduction dans la copie SQLite.
    admin.store.run('UPDATE api_keys SET scopes = ? WHERE id = ?', [JSON.stringify(remaining), key.id])
  }
  const denied = revoke ? { status: 401, code: 'key_revoked' } : { status: 403, code: 'forbidden_scope' }
  return { client, admin, owner, id: notification.id, ticket, denied }
}

for (const revoke of [true, false]) {
  const change = revoke ? 'révocation' : 'réduction de droits'

  test(`Deux instances — ticket émis avant ${change}`, async t => {
    const { client, ticket } = await fixture(t, revoke, ['notify:read'])
    assert.equal(client.consumeStreamTicket(ticket), null)
    assert.equal(client.consumeStreamTicket(ticket), null)
  })

  test(`Deux instances — écritures après ${change}`, async t => {
    const { client, admin, owner, id, denied } = await fixture(t, revoke, ['notify:read'])
    assert.throws(() => client.createNotification(owner, { title: 'Refusée' }), denied)
    assert.throws(() => client.updateNotification(owner, id, { read: true }), denied)
    assert.throws(() => client.readAll(owner), denied)
    const stored = admin.store.all('SELECT id, read_at FROM notifications')
    assert.equal(stored.length, 1)
    assert.equal(stored[0].id, id)
    assert.equal(stored[0].read_at, null)
    assert.equal(admin.store.get('SELECT count FROM usage WHERE key_id = ?', [owner.id]).count, 1)
    if (!revoke) assert.equal(client.getNotification(owner, id).read, false)
  })

  test(`Deux instances — lectures après ${change}`, async t => {
    const { client, owner, id, ticket, denied } = await fixture(t, revoke, ['stream', 'notify:write'])
    assert.throws(() => client.getNotification(owner, id), denied)
    assert.throws(() => client.listNotifications(owner), denied)
    assert.throws(() => client.stats(owner), denied)
    assert.equal(client.consumeStreamTicket(ticket), null)
  })
}
