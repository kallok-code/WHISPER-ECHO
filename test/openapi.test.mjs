import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCore } from '../src/core.mjs'
import { createWhisperServer } from '../src/server.mjs'
import { validateRegistry } from '../src/modules.mjs'
import { ADMIN, createKey, request, startServer } from './helpers.mjs'

// Compare les réponses HTTP au document réellement servi.
function responseSchema(spec, route, response) {
  const declared = spec.paths[route].post.responses[response.status]
  assert.ok(declared, `POST ${route} : statut ${response.status} absent du contrat`)
  const { schema } = declared.content['application/json']
  const resolve = item => item.$ref ? spec.components.schemas[item.$ref.split('/').at(-1)] : item
  const shape = resolve(schema)
  const variants = (shape.oneOf ?? [shape]).map(resolve)
  // Les variantes de rejeu se distinguent par leurs champs obligatoires et supplémentaires.
  const matches = variants.filter(candidate =>
    (candidate.required ?? []).every(key => Object.hasOwn(response.json, key)) &&
    (candidate.additionalProperties !== false || Object.keys(response.json).every(key => Object.hasOwn(candidate.properties, key))))
  assert.equal(matches.length, 1, 'Une seule variante de réponse doit correspondre à ' + route)
  const [resolved] = matches
  for (const key of resolved.required ?? []) {
    assert.ok(Object.hasOwn(response.json, key), `champ manquant : ${key}`)
  }
  return resolved
}

test('OpenAPI — ticket SSE et erreurs de validation ou d’adaptateur', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const { token } = await createKey(s.base)
  const { json: spec } = await request(s.base, '/openapi.json')
  const post = (path, body) => request(s.base, path, { method: 'POST', token, body })
  const ticket = await post('/v1/stream/ticket')
  assert.equal(ticket.status, 201)
  assert.equal(responseSchema(spec, '/v1/stream/ticket', ticket).properties.ttl_s.const, ticket.json.ttl_s)
  assert.ok(!spec.paths['/v1/stream/ticket'].post.responses[200])
  const invalid = await post('/v1/notifications', {})
  const malformed = await post('/v1/ingest/hermes', {})
  assert.equal(invalid.status, 422)
  assert.equal(malformed.status, 422)
  const errors = responseSchema(spec, '/v1/notifications', invalid)
  assert.deepEqual(responseSchema(spec, '/v1/ingest/{adapter}', malformed), errors)
  const { oneOf } = errors.properties.error.properties.details
  assert.ok(oneOf.some(s => s.type === 'object'))
  assert.equal(malformed.json.error.details.field, 'body')
  const issues = oneOf.find(s => s.type === 'array')
  assert.deepEqual(issues.items.required, ['field', 'issue'])
  assert.ok(Array.isArray(invalid.json.error.details))
  for (const issue of invalid.json.error.details) {
    for (const key of issues.items.required) assert.equal(typeof issue[key], issues.items.properties[key].type)
  }
})

function registryFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'whisper-registry-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (path, data) => writeFileSync(join(root, path), JSON.stringify(data))
  const register = modules => write('registry.json', { schema: 'forge-awen.modules.v1', modules })
  const entry = { id: 'adapter-monflux', path: 'adapters/monflux' }
  const meta = { name: 'monflux', version: '1.0.0', kind: 'adapter', entry: 'adapter.mjs' }
  mkdirSync(join(root, entry.path), { recursive: true })
  write(join(entry.path, 'module.json'), meta)
  writeFileSync(join(root, entry.path, meta.entry),
    "export function normalize({ message }) { return { title: 'Mon flux', source: 'monflux', body: message } }")
  register([entry])
  return { root, entry, register }
}

test('OpenAPI — le registre propre au serveur pilote ingestion, rejeu et documentation', async t => {
  const { root } = registryFixture(t)
  const core = createCore({ dbPath: ':memory:', adminKey: ADMIN, modulesRoot: root, quiet: true })
  const app = createWhisperServer(core, { quiet: true })
  t.after(async () => { await app.close(); core.close() })
  const { port } = await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${port}`
  const { token } = await createKey(base)
  const { json: spec } = await request(base, '/openapi.json')
  const route = '/v1/ingest/{adapter}'
  assert.deepEqual(spec.paths[route].parameters[0].schema.enum, ['monflux'])
  const ingest = () => request(base, '/v1/ingest/monflux', {
    method: 'POST', token, headers: { 'idempotency-key': 'sample' }, body: { message: 'Salut' }
  })
  const created = await ingest()
  const replay = await ingest()
  assert.equal(created.status, 201)
  assert.equal(replay.status, 200)
  assert.equal(created.json.source, 'monflux')
  assert.equal(created.json.body, 'Salut')
  assert.equal(replay.json.id, created.json.id)
  const replayHeader = spec.paths[route].post.responses[200].headers['Idempotent-Replayed']
  assert.equal(replay.headers.get('idempotent-replayed'), replayHeader.schema.const)
  assert.equal(created.headers.get('location'), `/v1/notifications/${created.json.id}`)
  assert.deepEqual(responseSchema(spec, route, created), spec.components.schemas.Notification)
  assert.deepEqual(responseSchema(spec, route, replay), spec.components.schemas.Notification)
})

test('Registre — refuse les doublons avant le chargement des adaptateurs', t => {
  const { root, entry, register } = registryFixture(t)
  register([entry, entry])
  assert.throws(() => validateRegistry(root), /id dupliqué/)
  register([entry, { ...entry, id: 'autre' }])
  assert.throws(() => validateRegistry(root), /nom dupliqué/)
})

for (const [route, path, body] of [
  ['/v1/notifications', '/v1/notifications', {title:'Essai', body:'Message initial', data:{test:true}}],
  ['/v1/ingest/{adapter}', '/v1/ingest/hermes', {title:'Essai', message:'Message initial'}]
]) {
  test('OpenAPI — rejeu avec ou sans droit de lecture sur ' + route, async t => {
    const s = await startServer()
    t.after(() => s.close())
    const {json:spec} = await request(s.base, '/openapi.json')
    const declared = spec.paths[route].post.responses[200]
    for (const read of [false, true]) {
      const scopes = read ? ['notify:write', 'notify:read'] : ['notify:write']
      const {token, key} = await createKey(s.base, {scopes})
      const send = () => request(s.base, path, {
        method:'POST', token, headers:{'Idempotency-Key':'notification-unique'}, body
      })
      const first = await send()
      const replay = await send()
      assert.equal(first.status, 201)
      assert.equal(replay.status, 200)
      assert.equal(typeof first.json.id, 'string')
      assert.deepEqual(responseSchema(spec, route, first), spec.components.schemas.Notification)
      assert.equal(replay.headers.get('idempotent-replayed'), declared.headers['Idempotent-Replayed'].schema.const)
      assert.equal(replay.headers.get('location'), null)
      assert.deepEqual(replay.json, read ? first.json : {id:first.json.id})
      const resolved = responseSchema(spec, route, replay)
      if (read) assert.deepEqual(resolved, spec.components.schemas.Notification)
      else {
        assert.deepEqual(resolved.required, ['id'])
        assert.deepEqual(Object.keys(resolved.properties), ['id'])
        assert.equal(resolved.additionalProperties, false)
        assert.equal(resolved.properties.id.type, 'string')
        assert.throws(() => responseSchema(spec, route, {...replay, json:{...replay.json, body:'extra'}}))
      }
      const usage = await request(s.base, '/v1/usage', {token})
      assert.equal(usage.status, read ? 200 : 403)
      if (read) assert.equal(usage.json.used, 1)
      else assert.equal(usage.json.error.code, 'forbidden_scope')
      const total = s.core.store.get('SELECT SUM(count) AS used FROM usage WHERE key_id = ?', [key.id])
      assert.equal(total.used, 1)
    }
    assert.equal(declared.content['application/json'].schema.oneOf.length, 2)
    assert.match(declared.description, /notify:read/)
  })
}

test('OpenAPI — la consultation de la consommation requiert notify:read', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const {json:spec} = await request(s.base, '/openapi.json')
  const usage = spec.paths['/v1/usage'].get
  assert.match(JSON.stringify(usage), /notify:read/)
  assert.match(JSON.stringify(spec.paths['/v1/me'].get), /notify:read/)
  assert.equal(usage.responses[403].content['application/json'].schema.$ref, '#/components/schemas/Error')
  const {token} = await createKey(s.base, { scopes: ['notify:write'] })
  const denied = await request(s.base, '/v1/usage', {token})
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.code, 'forbidden_scope')
})

test('OpenAPI — 429 Telegram et délai de reprise conformes à la réponse locale', async t => {
  const s = await startServer({telegramSecret:'essai', telegramKey:'essai',
    telegramLimit:{perAddress:1, now:()=>15000}})
  t.after(() => s.close())
  const route = '/v1/hooks/telegram'
  const {json:spec} = await request(s.base, '/openapi.json')
  const send = () => request(s.base, route, {method:'POST', body:{}})
  assert.equal((await send()).status, 401)
  const limited = await send()
  assert.equal(limited.status, 429)
  assert.deepEqual(responseSchema(spec, route, limited), spec.components.schemas.Error)
  const retry = spec.paths[route].post.responses[429].headers['Retry-After'].schema
  assert.equal(retry.type, 'integer')
  assert.equal(retry.minimum, 1)
  assert.equal(limited.headers.get('retry-after'), '45')
  assert.equal(limited.json.error.details.retry_after, 45)
})

test('OpenAPI — destination HTTPS exacte et erreurs de création de webhook', async t => {
  // Enregistrement seul, sans émission de notification ni appel HTTP sortant.
  const target = 'https://example.test/hook'
  const s = await startServer({webhookTargets:[target]})
  t.after(() => s.close())
  const {json:spec} = await request(s.base, '/openapi.json')
  const url = spec.components.schemas.WebhookCreate.properties.url
  const allowedShape = new RegExp(url.pattern, 'u')
  assert.match(url.description, /exacte/)
  assert.match(target, allowedShape)
  for (const bad of ['http://example.test/hook', 'https://nom@example.test/hook',
    'https://example.test/hook?option=1', 'https://example.test/hook#partie']) {
    assert.doesNotMatch(bad, allowedShape)
  }
  const route = '/v1/webhooks'
  const {token} = await createKey(s.base, {plan:'pro'})
  const create = body => request(s.base, route, {method:'POST', token, body})
  for (const body of [{}, {url:target + '/autre'}]) {
    const invalid = await create(body)
    assert.equal(invalid.status, 422)
    assert.deepEqual(responseSchema(spec, route, invalid), spec.components.schemas.Error)
  }
  assert.equal((await create({url:target})).status, 201)
})
