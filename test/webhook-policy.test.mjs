import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createWebhookPolicy } from '../src/webhook-policy.mjs'

// Le résolveur et le transport sont des doublures. Aucun socket, serveur ou DNS réel.
const target = 'https://example.test/hook'
const public4 = { address: '93.184.216.34', family: 4 }
const public6 = { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
const private4 = { address: '10.2.3.4', family: 4 }
const private6 = { address: 'fd12:3456::42', family: 6 }
const forbiddenForms = [
  target + '?option=1', target + '#section', target + '?', target + '#',
  'https://nom@example.test/hook'
]

function fixture({ answers = [[public4]], status = 204 } = {}) {
  const lookups = []
  const requests = []
  const input = {
    body: JSON.stringify({ event: 'notification.created', message: 'Écho simulé' }),
    headers: { 'content-type': 'application/json', 'x-whisper-delivery': 'fixture' },
    signal: new AbortController().signal
  }
  const options = {
    async lookup(host, flags) {
      lookups.push({ host, flags })
      const answer = answers[lookups.length - 1]
      if (answer instanceof Error) throw answer
      if (!answer) throw new Error('Résolution imprévue')
      return answer.map(row => ({ ...row }))
    },
    request(config, callback) {
      const call = { config, bodies: [] }
      requests.push(call)
      const transport = new EventEmitter()
      transport.end = body => {
        call.bodies.push(body)
        queueMicrotask(() => callback({
          statusCode: status,
          headers: { location: 'https://autre.test/cible' },
          destroy() {}
        }))
      }
      return transport
    }
  }
  return { lookups, requests, input, options }
}

const policy = (f, webhookTargets = [target]) =>
  createWebhookPolicy({ ...f.options, webhookTargets })
const rejected = (operation, label) => assert.rejects(async () => operation(), label)

test('Webhooks — aucun envoi sans destination explicitement autorisée', async () => {
  const f = fixture()
  for (const p of [createWebhookPolicy(f.options), policy(f, [])]) {
    await rejected(() => p.assertAllowed(target))
    await rejected(() => p.post(target, f.input))
  }
  assert.deepEqual(f.lookups, [])
  assert.deepEqual(f.requests, [])
})

test('Webhooks — autorisation exacte du protocole, du nom et du chemin avant résolution', async () => {
  const f = fixture()
  const p = policy(f)
  await p.assertAllowed(target)
  for (const url of [
    'http://example.test/hook', 'https://example.test:8443/hook',
    'https://autre.test/hook', 'https://sub.example.test/hook',
    'https://example.test/Hook', target + '/', target + '/autre',
    ...forbiddenForms
  ]) {
    await rejected(() => p.assertAllowed(url), url)
    await rejected(() => p.post(url, f.input), url)
  }
  assert.deepEqual(f.lookups, [])
  assert.deepEqual(f.requests, [])
})

test('Webhooks — paramètres, fragments et identité interdits même dans la configuration', async () => {
  const f = fixture()
  for (const url of forbiddenForms) {
    await rejected(() => policy(f, [url]).assertAllowed(url), url)
    await rejected(() => policy(f, [url]).post(url, f.input), url)
  }
  assert.deepEqual(f.lookups, [])
  assert.deepEqual(f.requests, [])
})

for (const address of [public4, public6]) {
  test('Webhooks — IPv' + address.family + ' publique vérifiée, identité TLS et corps conservés', async () => {
    const f = fixture({ answers: [[address]] })
    const result = await policy(f).post(target, f.input)
    assert.equal(result.status, 204)
    assert.deepEqual(f.lookups, [{ host: 'example.test', flags: { all: true, verbatim: true } }])
    assert.equal(f.requests.length, 1)
    const [{ config, bodies }] = f.requests
    assert.equal(config.hostname, address.address)
    assert.equal(config.servername, 'example.test')
    assert.equal(config.headers.host, 'example.test')
    assert.equal(config.headers['x-whisper-delivery'], 'fixture')
    assert.equal(config.rejectUnauthorized, true)
    assert.equal(config.agent, false)
    assert.equal(config.method, 'POST')
    assert.equal(config.path, '/hook')
    assert.equal(Number(config.port), 443)
    assert.equal(config.signal, f.input.signal)
    assert.deepEqual(bodies, [f.input.body])
  })
}

test('Webhooks — résolution absente, locale, privée ou mixte refusée avant tout transport', async () => {
  for (const answer of [
    [], new Error('Résolution indisponible'), [private4], [private6],
    [{ address: '127.0.0.1', family: 4 }], [{ address: '::1', family: 6 }],
    [{ address: '169.254.10.20', family: 4 }], [{ address: 'fe80::1', family: 6 }],
    [{ address: '::ffff:10.2.3.4', family: 6 }],
    [public4, private4], [private6, public6], [public4, private6], [public6, private4]
  ]) {
    const f = fixture({ answers: [answer] })
    await rejected(() => policy(f).post(target, f.input), JSON.stringify(answer))
    assert.equal(f.lookups.length, 1)
    assert.deepEqual(f.requests, [])
  }
})

test('Webhooks — nouvelle résolution à chaque tentative, refus après changement de destination', async () => {
  const f = fixture({ answers: [[public4], [private4], [public6]] })
  const p = policy(f)
  assert.equal((await p.post(target, f.input)).status, 204)
  await rejected(() => p.post(target, f.input))
  assert.equal(f.requests.length, 1)
  assert.equal((await p.post(target, f.input)).status, 204)
  assert.equal(f.lookups.length, 3)
  assert.deepEqual(f.requests.map(r => r.config.hostname), [public4.address, public6.address])
})

test('Webhooks — réponse DNS reçue après annulation, aucune livraison tardive', async () => {
  const f = fixture()
  const controller = new AbortController()
  const dns = Promise.withResolvers()
  const started = Promise.withResolvers()
  f.options.lookup = async () => {
    started.resolve()
    return dns.promise
  }
  const pending = policy(f).post(target, { ...f.input, signal: controller.signal })
  await started.promise
  controller.abort()
  dns.resolve([public4])
  await assert.rejects(pending, { name: 'AbortError' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.requests, [])
})

test('Webhooks — aucune redirection suivie, même vers une autre destination autorisée', async () => {
  const f = fixture({ status: 302, answers: [[public4], [public6]] })
  const p = policy(f, [target, 'https://autre.test/cible'])
  const result = await p.post(target, f.input)
  assert.equal(result.status, 302)
  assert.equal(f.lookups.length, 1)
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].config.hostname, public4.address)
})

test('Webhooks — une autorisation retirée pendant le DNS annule le transport', async () => {
  const f = fixture()
  const p = policy(f)
  await rejected(() => p.post(target, {...f.input, stillAllowed:()=>false}))
  assert.equal(f.lookups.length, 1)
  assert.equal(f.requests.length, 0)
})

test('Webhooks — aucune configuration invalide ne crée de base ni de clé', async () => {
  const {start} = await import('../src/cli.mjs')
  const {mkdtemp, readdir, rm} = await import('node:fs/promises')
  const {join} = await import('node:path')
  const {tmpdir} = await import('node:os')
  const {configuredTargets} = await import('../src/webhook-policy.mjs')
  assert.deepEqual(configuredTargets(undefined),[])
  assert.deepEqual(configuredTargets(JSON.stringify([target])),[target])
  for (const invalid of ['', 'null', 'false', '{}','[', '["http://localhost"]']) {
    assert.throws(()=>configuredTargets(invalid))
  }
  const dir = await mkdtemp(join(tmpdir(),'whisper-invalid-'))
  try {
    for (const option of [{webhookAttempts:0},{webhookAttempts:7},{webhookAttempts:1.5},
      {webhookTargets:['https://127.0.0.1/hook']},{webhookTargets:['https://[::1]/hook']}]) {
      await assert.rejects(()=>start({port:0, dataDir:join(dir,'data'), quiet:true,...option}))
    }
    assert.deepEqual(await readdir(dir), [])
  } finally { await rm(dir, {recursive:true,force:true}) }
})
