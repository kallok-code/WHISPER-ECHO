import test from 'node:test'
import assert from 'node:assert/strict'
import { startServer, request, createKey, ADMIN } from './helpers.mjs'
import { createCore } from '../src/core.mjs'
import { createWhisperServer } from '../src/server.mjs'
import { createModules, validateRegistry } from '../src/modules.mjs'
import { normalize as normalizeTelegram, sendMessage } from '../modules/adapters/telegram/adapter.mjs'

test('FORGE AWEN — registre de modules valide et complet', async () => {
  const modules = validateRegistry()
  const kinds = Object.fromEntries(modules.map(m => [m.name, m.kind]))
  assert.equal(kinds.hermes, 'adapter')
  assert.equal(kinds.cline, 'adapter')
  assert.equal(kinds.gps, 'adapter')
  assert.equal(kinds.telegram, 'adapter')
  assert.equal(kinds['telegram-chatbot'], 'chatbot')
  assert.equal(kinds['joyaux-awen-primal'], 'surface')
  const loader = createModules()
  for (const m of modules) {
    assert.match(m.version, /^\d+\.\d+\.\d+$/)
    if (m.kind === 'adapter') {
      const { meta, module } = await loader.adapter(m.name)
      assert.equal(meta.name, m.name)
      assert.equal(typeof module.normalize, 'function')
    }
  }
})

test('Adaptateurs — hermes, cline, gps via /v1/ingest', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { token } = await createKey(s.base, { name: 'hermes', plan: 'pro' })

  const hermes = await request(s.base, '/v1/ingest/hermes', {
    method: 'POST', token,
    body: { title: 'Audit terminé', message: '45 règles intactes.', level: 'success', tags: ['audit'], data: { session: 'default' } }
  })
  assert.equal(hermes.status, 201)
  assert.equal(hermes.json.source, 'hermes')
  assert.equal(hermes.json.level, 'success')
  assert.equal(hermes.json.title, 'Audit terminé')

  const hermesDefault = await request(s.base, '/v1/ingest/hermes', { method: 'POST', token, body: { text: 'Simple message' } })
  assert.equal(hermesDefault.status, 201)
  assert.equal(hermesDefault.json.title, 'Hermes')
  assert.equal(hermesDefault.json.body, 'Simple message')

  const hermesBad = await request(s.base, '/v1/ingest/hermes', { method: 'POST', token, body: {} })
  assert.equal(hermesBad.status, 422)
  assert.equal(hermesBad.json.error.code, 'adapter_error')
  assert.equal(hermesBad.json.error.details.field, 'body')

  const cline = await request(s.base, '/v1/ingest/cline', {
    method: 'POST', token,
    body: { type: 'error', message: 'Tests rouges sur main', task_id: 'task-77', tool: 'terminal' }
  })
  assert.equal(cline.status, 201)
  assert.equal(cline.json.source, 'cline')
  assert.equal(cline.json.level, 'critical')
  assert.equal(cline.json.title, 'Cline · error')
  assert.equal(cline.json.data.cline.task_id, 'task-77')

  const gps = await request(s.base, '/v1/ingest/gps', {
    method: 'POST', token,
    body: { lat: 46.9063, lon: -70.906, accuracy_m: 12, event: 'arrival', label: 'Bureau' }
  })
  assert.equal(gps.status, 201)
  assert.equal(gps.json.source, 'gps')
  assert.equal(gps.json.title, 'GPS · Bureau')
  assert.match(gps.json.body, /46\.90630, -70\.90600 · ±12 m/)
  assert.equal(gps.json.data.lat, 46.9063)
  assert.deepEqual(gps.json.tags.sort(), ['arrival', 'gps'].sort())

  const sos = await request(s.base, '/v1/ingest/gps', { method: 'POST', token, body: { lat: 45, lon: -73, event: 'sos' } })
  assert.equal(sos.status, 201)
  assert.equal(sos.json.level, 'critical')
  assert.equal(sos.json.priority, 9)

  const gpsBad = await request(s.base, '/v1/ingest/gps', { method: 'POST', token, body: { lat: 200, lon: 0 } })
  assert.equal(gpsBad.status, 422)
  assert.equal(gpsBad.json.error.details.field, 'lat')
  const gpsBadEvent = await request(s.base, '/v1/ingest/gps', { method: 'POST', token, body: { lat: 45, lon: -73, event: 'explosion' } })
  assert.equal(gpsBadEvent.status, 422)

  const unknown = await request(s.base, '/v1/ingest/nope', { method: 'POST', token, body: { a: 1 } })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'unknown_adapter')

  const idemHeaders = { 'idempotency-key': 'tg-1' }
  const a = await request(s.base, '/v1/ingest/hermes', { method: 'POST', token, headers: idemHeaders, body: { message: 'x' } })
  const b = await request(s.base, '/v1/ingest/hermes', { method: 'POST', token, headers: idemHeaders, body: { message: 'x' } })
  assert.equal(a.status, 201)
  assert.equal(b.status, 200)
  assert.equal(b.json.id, a.json.id)
})

test('Telegram — normalisation Update, sendMessage et webhook secret', async t => {
  const update = {
    update_id: 9001,
    message: {
      message_id: 12,
      date: 1797300000,
      chat: { id: 424242, type: 'private', first_name: 'Kevin' },
      from: { id: 424242, is_bot: false, first_name: 'Kevin', username: 'kevin' },
      text: 'Rappel : valider le design.'
    }
  }
  const normalized = normalizeTelegram(update)
  assert.equal(normalized.source, 'telegram')
  assert.equal(normalized.title, 'Telegram · Kevin')
  assert.equal(normalized.body, 'Rappel : valider le design.')
  assert.equal(normalized.data.update_id, 9001)
  assert.equal(normalized.data.chat_id, 424242)

  const callback = normalizeTelegram({
    update_id: 9002,
    callback_query: { id: 'cb1', from: { id: 7, first_name: 'A' }, data: 'ok', message: { message_id: 3, chat: { id: 8, type: 'private' } } }
  })
  assert.match(callback.body, /Bouton : ok/)
  assert.equal(callback.data.kind, 'callback_query')
  assert.throws(() => normalizeTelegram({ update_id: 1, poll: {} }), /non pris en charge/)

  let captured = null
  const fakeFetch = async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) }
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 55 } }) }
  }
  const sent = await sendMessage({ token: '123:ABC', chatId: 42, text: 'Bonjour', fetchImpl: fakeFetch })
  assert.equal(sent.message_id, 55)
  assert.match(captured.url, /api\.telegram\.org\/bot123:ABC\/sendMessage$/)
  assert.equal(captured.body.chat_id, 42)
  await assert.rejects(() => sendMessage({ token: 'x', chatId: 1, text: 'a'.repeat(4097), fetchImpl: fakeFetch }), /4096/)

  const setup = async (telegramSecret, telegramKey) => {
    const s = await startServer({ telegramSecret, telegramKey })
    const { token } = await createKey(s.base, { name: 'telegram', plan: 'pro' })
    return { s, token }
  }
  // secret non configuré → 503
  const s0 = await startServer()
  t.after(() => s0.close())
  const cfg = await request(s0.base, '/v1/hooks/telegram', { method: 'POST', body: update })
  assert.equal(cfg.status, 503)
  assert.equal(cfg.json.error.code, 'telegram_not_configured')

  // Hooks : le secret et la clé propriétaire sont connus avant de démarrer le serveur.
  const core = createCore({ dbPath: ':memory:', adminKey: ADMIN, quiet: true })
  const issued = core.createKey({ name: 'tg', plan: 'pro' })
  const app = createWhisperServer(core, { quiet: true, telegramSecret: 'tg-secret-123', telegramKey: issued.token })
  const address = await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${address.port}`
  t.after(async () => { await app.close(); core.close() })

  const wrong = await request(base, '/v1/hooks/telegram', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, body: update
  })
  assert.equal(wrong.status, 401)
  const ok = await request(base, '/v1/hooks/telegram', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'tg-secret-123' }, body: update
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
  assert.ok(ok.json.id)
  const replay = await request(base, '/v1/hooks/telegram', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'tg-secret-123' }, body: update
  })
  assert.equal(replay.status, 200)
  assert.equal(replay.json.replayed, true)
  assert.equal(replay.json.id, ok.json.id)
  const ignored = await request(base, '/v1/hooks/telegram', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'tg-secret-123' }, body: { update_id: 5, poll: {} }
  })
  assert.equal(ignored.status, 200)
  assert.equal(ignored.json.ignored, true)

  const list = await request(base, '/v1/notifications', { token: issued.token })
  assert.equal(list.status, 200)
  assert.equal(list.json.items.length, 1)
  assert.equal(list.json.items[0].source, 'telegram')
  assert.equal(list.json.items[0].title, 'Telegram · Kevin')
})

test('Chatbot — /help, /status, /list, /read, /echo, /stats', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { token } = await createKey(s.base, { name: 'chat', plan: 'pro' })

  const help = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: '/help' } })
  assert.equal(help.status, 200)
  assert.match(help.json.reply, /\/echo/)
  assert.equal(help.json.kind, 'command')

  const echo = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: '/echo Bonjour depuis le chat' } })
  assert.equal(echo.status, 200)
  assert.match(echo.json.reply, /Écho créé/)
  assert.equal(echo.json.data.notification.source, 'chat')
  const id = echo.json.data.notification.id

  const list = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: '/list 5' } })
  assert.match(list.json.reply, new RegExp(id))

  const read = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: `/read ${id.slice(0, 12)}` } })
  assert.match(read.json.reply, /^Lu · /)

  const status = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: '/status' } })
  assert.match(status.json.reply, /Plan : pro/)
  assert.match(status.json.reply, /Non-lus : 0/)

  const stats = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: '/stats' } })
  assert.match(stats.json.reply, /Total 1/)
  assert.match(stats.json.reply, /chat 1/)

  const unknown = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: '/zzz' } })
  assert.match(unknown.json.reply, /Commande inconnue/)
  const plain = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: 'salut' } })
  assert.match(plain.json.reply, /\/help/)
  const empty = await request(s.base, '/v1/chat', { method: 'POST', token, body: { message: '' } })
  assert.equal(empty.status, 422)
})
