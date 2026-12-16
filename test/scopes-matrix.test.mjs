import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN, request, startServer } from './helpers.mjs'

// Contrat RC4 indépendant de l’implémentation des permissions dans le serveur.
const R = 'notify:read', W = 'notify:write', S = 'stream', C = 'chat', H = 'webhooks:write'
const all = [R, W, S, C, H]
const hook = { url: 'https://example.test/hook' }
const profiles = [
  ['écriture', [W]], ['lecture', [R]], ['lecture et écriture', [R, W]],
  ['lecture et flux', [R, S]], ['flux seul', [S]], ['chat seul', [C]],
  ['chat et lecture', [C, R]], ['chat et écriture', [C, W]],
  ['chat et lecture-écriture', [C, R, W]], ['webhooks', [H]],
  ['droits applicatifs complets', all], ['révoquée', all, 'key_revoked'],
  ['sans clé', all, 'missing_key'], ['administration', ['*']]
]

async function fixture(t) {
  const server = await startServer({ webhookTargets: [hook.url] })
  t.after(() => server.close())
  // Compter les échanges vérifiés, hors initialisation et assertions complémentaires.
  const counts = { accepted: 0, refused: 0 }
  function verify(label, status, expected, code, expectedCode) {
    assert.equal(status, expected, label)
    assert.equal(code, expectedCode, label)
    counts[expected >= 400 ? 'refused' : 'accepted']++
  }
  async function check(token, method, route, status, body, code) {
    const result = await request(server.base, '/v1/' + route, { method, token, body })
    const suffix = route === 'chat' ? ' ' + body.message.split(' ')[0] : ''
    verify(method + ' ' + route + suffix, result.status, status, result.json?.error?.code, code)
    return result.json
  }
  // Une réponse SSE inattendue ne doit jamais bloquer le test des refus.
  async function stream(token, ticket, expected) {
    const query = ticket ? '?ticket=' + encodeURIComponent(ticket) : ''
    const response = await fetch(server.base + '/v1/stream' + query, {
      headers: token ? { authorization: 'Bearer ' + token } : {},
      signal: AbortSignal.timeout(5000), redirect: 'error'
    })
    if (response.status !== expected) await response.body.cancel()
    assert.equal(response.status, expected, 'GET stream')
    if (expected === 401) {
      verify('GET stream', response.status, expected, (await response.json()).error.code, 'invalid_ticket')
      return
    }
    assert.match(response.headers.get('content-type'), /^text\/event-stream/)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    t.after(() => reader.cancel().catch(() => {}))
    let buffer = ''
    async function next(event) {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read()
        assert.equal(done, false, 'Flux interrompu avant ' + event)
        buffer += value
      }
      const end = buffer.indexOf('\n\n')
      const frame = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      assert.equal(frame.match(/^event: (.+)$/m)?.[1], event)
      return JSON.parse(frame.match(/^data: (.+)$/m)[1])
    }
    assert.equal((await next('ready')).ok, true)
    verify('GET stream', response.status, expected)
    return next
  }
  function report(expected) {
    const total = counts.accepted + counts.refused
    assert.equal(total, expected, 'Taille de la matrice')
    assert.equal(server.core.store.get('SELECT COUNT(*) AS n FROM webhook_deliveries').n, 0)
    assert.equal(server.core.store.get('SELECT COUNT(*) AS n FROM webhook_outbox').n, 0)
    t.diagnostic(`${total} échanges vérifiés (succès ${counts.accepted}, refus attendus ${counts.refused})`)
  }
  return { core: server.core, check, stream, report }
}

for (const [label, scopes, failure] of profiles) {
  test('Contrat des droits · ' + label, async t => {
    const { core, check, stream, report } = await fixture(t)
    const admin = scopes.includes('*')
    const issued = admin ? { token: ADMIN } : core.createKey({ name: 'profil', plan: 'pro', scopes: all })
    const identity = core.resolveIdentity(issued.token).identity
    // Créer le repère avec les droits complets, puis appliquer le profil dans la base en mémoire.
    const { notification: seed } = core.createNotification(identity, { title: 'Repère' })
    const target = core.createKey({ name: 'cible', plan: 'free' }).key
    if (!admin) core.store.run('UPDATE api_keys SET scopes = ? WHERE id = ?', [JSON.stringify(scopes), issued.key.id])
    if (failure === 'key_revoked') core.revokeKey(issued.key.id)
    const token = failure === 'missing_key' ? undefined : issued.token
    const allows = required => !failure && (admin || required.every(scope => scopes.includes(scope)))
    async function op(required, method, route, body, success = 200) {
      if (failure) return check(token, method, route, 401, body, failure)
      if (!allows(required)) return check(token, method, route, 403, body,
        required.includes('*') ? 'admin_required' : 'forbidden_scope')
      return check(token, method, route, success, body)
    }

    const me = await op([], 'GET', 'me')
    if (!failure) {
      assert.deepEqual(new Set(me.key.scopes), new Set(scopes))
      assert.equal(Object.hasOwn(me, 'usage'), allows([R]))
    }
    const usage = await op([R], 'GET', 'usage')
    if (allows([R])) assert.deepEqual(usage, me.usage)
    await op([R], 'GET', 'stats')
    const list = await op([R], 'GET', 'notifications')
    if (allows([R])) assert.deepEqual(list.items.map(n => n.id), [seed.id])
    const route = 'notifications/' + seed.id
    await op([R], 'GET', route)
    await op([W], 'POST', 'notifications', { title: 'Exemple' }, 201)
    await op([W], 'POST', 'ingest/hermes', { message: 'Essai' }, 201)
    await op([W], 'POST', 'ingest/cline', { type: 'error', message: 'Essai' }, 201)
    await op([W], 'POST', 'ingest/gps', { lat: 0, lon: 0 }, 201)
    await op([W], 'POST', 'ingest/telegram', { update_id: 1, message: { text: 'Essai' } }, 201)

    const chat = (extra, message) => op([C, ...extra], 'POST', 'chat', { message })
    await chat([], '/help')
    await chat([], 'Bonjour')
    await chat([R], '/status')
    await chat([R], '/stats')
    const items = await chat([R], '/list 20')
    if (allows([C, R])) assert.ok(items.reply.includes(seed.id))
    const echo = await chat([W], '/echo Exemple')
    if (allows([C, W])) assert.equal(echo.data.notification.body, 'Exemple')
    // Une réponse de refus ne suffit pas si la création a quand même été enregistrée.
    const creations = (allows([W]) ? 5 : 0) + (allows([C, W]) ? 1 : 0)
    assert.equal(core.store.get('SELECT COUNT(*) AS n FROM notifications').n, 1 + creations)
    await chat([R, W], '/read ' + seed.id)
    const readSeed = () => {
      const row = core.store.get('SELECT read_at, dismissed_at FROM notifications WHERE id = ?', [seed.id])
      return { read: Boolean(row.read_at), dismissed_at: row.dismissed_at }
    }
    assert.equal(readSeed().read, allows([C, R, W]))
    await op([R, W], 'PATCH', route, { read: false })
    assert.equal(readSeed().read, false)
    await op([R, W], 'POST', 'notifications/read-all')
    assert.equal(readSeed().read, allows([R, W]))
    await op([R, W], 'DELETE', route)
    assert.equal(Boolean(readSeed().dismissed_at), allows([R, W]))

    const ticket = await op([R, S], 'POST', 'stream/ticket', undefined, 201)
    await stream(token, null, 401)
    if (allows([R, S])) {
      assert.ok(ticket.ticket)
      await stream(null, ticket.ticket, 200)
      await stream(null, ticket.ticket, 401)
    }

    const countKeys = () => core.store.get('SELECT COUNT(*) AS n FROM api_keys').n
    const keyCount = countKeys()
    await op(['*'], 'GET', 'admin/keys')
    await op(['*'], 'POST', 'admin/keys', { name: 'nouvelle' }, 201)
    assert.equal(countKeys(), keyCount + Number(admin))
    await op(['*'], 'POST', 'admin/keys/' + target.id + '/plan', { plan: 'pro' })
    await op(['*'], 'POST', 'admin/keys/' + target.id + '/revoke')
    const after = core.store.get('SELECT plan, status FROM api_keys WHERE id = ?', [target.id])
    assert.equal(after.plan, admin ? 'pro' : 'free')
    assert.equal(after.status, admin ? 'revoked' : 'active')

    // Dernière phase, sans création ou modification de notification après inscription.
    const created = await op([H], 'POST', 'webhooks', hook, 201)
    const hooks = await op([H], 'GET', 'webhooks')
    if (allows([H])) {
      assert.ok(created.id)
      assert.deepEqual(hooks.map(h => h.id), [created.id])
      assert.ok(!('secret' in hooks[0]))
    }
    await op([H], 'DELETE', 'webhooks/' + (created.id ?? 'absent'))
    assert.equal(core.store.get('SELECT COUNT(*) AS n FROM webhooks').n, 0)
    report(29 + (allows([R, S]) ? 2 : 0))
  })
}

test('Identité étrangère · isolation REST, chat, SSE et gestion des webhooks', async t => {
  const { core, check, stream, report } = await fixture(t)
  const a = core.createKey({ name: 'A', plan: 'pro' }).token
  const b = core.createKey({ name: 'B', plan: 'pro' }).token
  const { ticket } = await check(b, 'POST', 'stream/ticket', 201)
  const next = await stream(null, ticket, 200)
  const other = await check(a, 'POST', 'notifications', 201, { title: 'Réservé à A' })
  const own = await check(b, 'POST', 'notifications', 201, { title: 'Réservé à B' })
  // Les deux écritures sont ordonnées. La première trame reçue par B doit être la sienne.
  assert.equal((await next('notification')).id, own.id)
  const route = 'notifications/' + other.id
  await check(b, 'GET', route, 404, undefined, 'not_found')
  await check(b, 'PATCH', route, 404, { read: true }, 'not_found')
  await check(b, 'DELETE', route, 404, undefined, 'not_found')
  assert.deepEqual((await check(b, 'GET', 'notifications', 200)).items.map(n => n.id), [own.id])
  assert.equal((await check(b, 'GET', 'stats', 200)).total, 1)
  const list = await check(b, 'POST', 'chat', 200, { message: '/list' })
  assert.ok(list.reply.includes(own.id) && !list.reply.includes(other.id))
  const read = await check(b, 'POST', 'chat', 200, { message: '/read ' + other.id })
  assert.match(read.reply, /^Introuvable/)
  assert.equal((await check(b, 'POST', 'notifications/read-all', 200)).updated, 1)
  const original = await check(a, 'GET', route, 200)
  assert.equal(original.read, false)
  assert.equal(original.dismissed_at, null)
  assert.equal((await check(ADMIN, 'GET', route, 200)).id, other.id)

  const registered = await check(a, 'POST', 'webhooks', 201, hook)
  assert.deepEqual(await check(b, 'GET', 'webhooks', 200), [])
  await check(b, 'DELETE', 'webhooks/' + registered.id, 404, undefined, 'not_found')
  await check(a, 'DELETE', 'webhooks/' + registered.id, 200)
  report(18)
})

test('Webhooks · le droit de gestion ne remplace pas le plan requis à la création', async t => {
  const { core, check, report } = await fixture(t)
  const { token } = core.createKey({ name: 'Découverte', scopes: [H], plan: 'free' })
  await check(token, 'POST', 'webhooks', 403, hook, 'plan_feature_locked')
  assert.deepEqual(await check(token, 'GET', 'webhooks', 200), [])
  report(2)
})
