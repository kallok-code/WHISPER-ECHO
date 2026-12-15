import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { openPilot } from '../src/pilot.mjs'
import { createPairing } from '../src/pairing.mjs'
import { request } from './helpers.mjs'

async function disposable(t) {
  const dir = await mkdtemp(join(tmpdir(), 'whisper-pilot-test-'))
  const opened = []
  t.after(async () => {
    for (const app of opened) await app.stop()
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, async start() {
    const app = await openPilot(dir)
    opened.push(app)
    const url = new URL(app.url)
    assert.equal(url.hostname, '127.0.0.1')
    assert.equal(url.protocol, 'http:')
    assert.equal(url.pathname + url.search + url.hash, '/?pilot=1')
    return { ...app, base: url.origin }
  } }
}

function pair({ base, code }, value = code) {
  return request(base, '/v1/pilot/pair', {
    method: 'POST', headers: { origin: base }, body: { code: value }
  })
}

test('Pilote — code à usage unique, remplacement et expiration à 120 secondes', () => {
  let time = 1000, issues = 0
  const p = createPairing(() => ++issues, () => time)
  const expired = { status: 410, code: 'pair_expired' }
  assert.throws(() => p.redeem('00000000'), expired)
  const prior = p.renew()
  assert.match(prior, /^\d{8}$/)
  const current = p.renew()
  assert.throws(() => p.redeem(prior), { status: 401, code: 'pair_invalid' })
  time += 119999
  assert.deepEqual(p.redeem(current), { token: 1 })
  assert.throws(() => p.redeem(current), expired)
  const late = p.renew()
  time += 120000
  assert.throws(() => p.redeem(late), expired)
  assert.equal(issues, 1)
})

test('Pilote — cinq essais incorrects verrouillent le code jusqu’au renouvellement', () => {
  let issues = 0
  const p = createPairing(() => ++issues)
  const code = p.renew()
  const wrong = code === '00000000' ? '11111111' : '00000000'
  for (const input of [wrong, Number(code), null, code + ' ', wrong]) {
    assert.throws(() => p.redeem(input), { status: 401, code: 'pair_invalid' })
  }
  assert.throws(() => p.redeem(code), { status: 410, code: 'pair_expired' })
  assert.equal(issues, 0)
  assert.deepEqual(p.redeem(p.renew()), { token: 1 })
})

// La destination TCP est toujours 127.0.0.1. Seuls les en-têtes varient.
function sendLocal(app, method, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(app.base + '/v1/pilot/pair', {
      method, headers: { 'content-type': 'application/json', ...headers }
    }, res => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end(method === 'POST' ? JSON.stringify({ code: app.code }) : undefined)
  })
}

test('Pilote — Host et Origin locaux obligatoires pour le jumelage et son prévol', async t => {
  const app = await (await disposable(t)).start()
  const foreign = { host: 'ailleurs.invalid', origin: 'http://ailleurs.invalid' }
  for (const headers of [{}, { origin: foreign.origin }, { host: foreign.host, origin: app.base },
    foreign, { origin: app.base, 'content-type': 'text/plain' }]) {
    assert.equal(await sendLocal(app, 'POST', headers), 403)
  }
  assert.equal(await sendLocal(app, 'OPTIONS', foreign), 403)
  assert.equal(await sendLocal(app, 'OPTIONS', { origin: app.base }), 204)
  // Les refus de provenance n’ont pas consommé les cinq essais du vrai code.
  const results = await Promise.all([pair(app), pair(app)])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 410])
})

test('Pilote — profil exclusif, notification conservée et anciennes clés retirées', async t => {
  const profile = await disposable(t)
  const first = await profile.start()
  await assert.rejects(profile.start(), /utilisé|verrouillé/)
  const initial = await pair(first)
  assert.equal(initial.status, 200)
  const token = initial.json.token
  assert.ok(typeof token === 'string' && token.length > 0)
  const me = await request(first.base, '/v1/me', { token })
  assert.equal(me.status, 200)
  assert.equal(me.json.key.is_admin, false)
  assert.equal((await request(first.base, '/v1/admin/keys', { token })).status, 403)
  const notification = await first.example()
  const path = '/v1/notifications/' + notification.id
  const before = await request(first.base, path, { token })
  assert.equal(before.status, 200)
  const next = await pair(first, first.renew())
  assert.equal(next.status, 200)
  assert.equal((await request(first.base, path, { token })).status, 401)
  const current = next.json.token
  assert.equal((await request(first.base, path, { token: current })).status, 200)
  await first.stop()
  const files = await readdir(profile.dir)
  assert.ok(!files.includes('admin.key'))
  for (const file of files) {
    const bytes = await readFile(join(profile.dir, file))
    assert.ok(!bytes.includes(token) && !bytes.includes(current) && !bytes.includes('wadm_'))
  }
  const resumed = await profile.start()
  assert.equal((await request(resumed.base, path, { token: current })).status, 401)
  const linked = await pair(resumed)
  assert.equal(linked.status, 200)
  const credential = { token: linked.json.token }
  const after = await request(resumed.base, path, credential)
  assert.equal(after.status, 200)
  assert.deepEqual(after.json, before.json)
  assert.equal((await request(resumed.base, '/v1/me', credential)).json.key.id, me.json.key.id)
  assert.equal((await request(resumed.base, path, { token: current })).status, 401)
})

test('Pilote — aucun fichier créé dans un dossier non dédié', async t => {
  const profile = await disposable(t)
  const foreign = join(profile.dir, 'document.txt')
  await writeFile(foreign, 'intact')
  await assert.rejects(profile.start())
  assert.deepEqual(await readdir(profile.dir), ['document.txt'])
  assert.equal(await readFile(foreign, 'utf8'), 'intact')
})

test('Pilote — un marqueur valide ne suffit pas si un fichier étranger est présent', async t => {
  const profile = await disposable(t)
  const app = await profile.start()
  await app.stop()
  const foreign = join(profile.dir, 'document.txt')
  await writeFile(foreign, 'intact')
  const database = join(profile.dir, 'pilot.sqlite')
  const before = await readFile(database)
  await assert.rejects(profile.start())
  assert.ok((await readFile(database)).equals(before))
  assert.equal(await readFile(foreign, 'utf8'), 'intact')
})

test('Pilote — la reprise refuse une clé révoquée sans la réactiver ni la remplacer', async t => {
  const profile = await disposable(t)
  const app = await profile.start()
  await app.stop()
  const path = join(profile.dir, 'pilot.sqlite')
  const db = new DatabaseSync(path)
  let prior
  try {
    // Simule la révocation hors ligne sur ce seul profil jetable.
    assert.equal(db.prepare("UPDATE api_keys SET status='revoked'").run().changes, 1)
    prior = db.prepare('SELECT id,status,prefix FROM api_keys').all()
  } finally { db.close() }
  await assert.rejects(profile.start(), /réactivation|contrôler/)
  const check = new DatabaseSync(path, { readOnly: true })
  try {
    assert.deepEqual(check.prepare('SELECT id,status,prefix FROM api_keys').all(), prior)
  } finally { check.close() }
})

test('Pilote — une base absente ou sans compte ne provoque aucune réinitialisation',async t=>{
  const {rename} = await import('node:fs/promises')
  const profile = await disposable(t)
  const app = await profile.start()
  await app.stop()
  const file = join(profile.dir,'pilot.sqlite')
  const saved = profile.dir + '.missing'
  try {
    await rename(file,saved)
    await assert.rejects(profile.start(),/incomplet/)
    assert.ok(!(await readdir(profile.dir)).includes('pilot.sqlite'))
  } finally { await rename(saved,file) }
  const db = new DatabaseSync(file)
  try { db.exec('DELETE FROM api_keys') } finally { db.close() }
  await assert.rejects(profile.start(),/contrôler/)
  const verify=new DatabaseSync(file,{readOnly:true})
  try { assert.equal(verify.prepare('SELECT COUNT(*) n FROM api_keys').get().n,0) } finally {verify.close()}
})
