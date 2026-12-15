import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCore } from '../src/core.mjs'
import { loadPlans } from '../src/plans.mjs'

function launch() {
  const child = fork(new URL('./fixtures/quota-worker.mjs', import.meta.url), [], {
    execArgv: [], timeout: 12000, stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  })
  const phases = { ready: Promise.withResolvers(), entering: Promise.withResolvers(), result: Promise.withResolvers() }
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
  child.on('message', message => phases[message.phase]?.resolve(message))
  let launchError
  child.on('error', error => { launchError = error })
  const wait = phase => Promise.race([phases[phase].promise, closed.then(({ code, signal }) => {
    throw launchError ?? new Error(`Fin prématurée du client à l’étape ${phase} (${signal ?? code})`)
  })])
  return { child, wait, closed }
}

async function race(t, { repeated = false, downgrade = false } = {}) {
  const tmp = await mkdtemp(join(tmpdir(), 'whisper-quota-'))
  const dbPath = join(tmp, 'quota.sqlite')
  const clients = []
  let core
  t.after(async () => {
    for (const { child } of clients) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
    await Promise.all(clients.map(c => c.closed))
    core?.close()
    await rm(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  })
  const at = '2026-12-15T12:00:00.000Z'
  const plans = loadPlans()
  plans.plans.free.quota_month = 2
  plans.plans.pro.quota_month = 10
  const config = { dbPath, plans, now: () => new Date(at) }
  core = createCore(config)
  const plan = downgrade ? 'pro' : 'free'
  const { token, key } = core.createKey({ name: 'quota-local', plan })
  const owner = core.resolveIdentity(token).identity
  core.createNotification(owner, { title: 'Déjà compté' })
  for (let i = 0; i < 3; i++) {
    const client = launch()
    clients.push(client)
    client.child.send({ phase: 'prepare', dbPath, plans, at, token, idempotencyKey: repeated ? 'shared' : 'event-' + i })
  }
  const all = phase => Promise.all(clients.map(c => c.wait(phase)))
  for (const ready of await all('ready')) assert.equal(ready.plan, plan)
  // Les identités sont déjà résolues. Une modification du plan peut précéder le traitement.
  if (downgrade) core.changePlan(key.id, 'free')
  // SQLite laisse les lecteurs WAL avancer mais retient les trois écrivains jusqu'au COMMIT.
  core.store.raw.exec('BEGIN IMMEDIATE')
  try {
    for (const c of clients) c.child.send({ phase: 'create' })
    await all('entering')
  } finally {
    core.store.raw.exec('COMMIT')
  }
  const results = await all('result')
  for (const c of clients) assert.equal((await c.closed).code, 0)
  core.close()
  core = createCore(config)
  const current = core.resolveIdentity(token).identity
  const { used, limit, remaining } = core.usageFor(current)
  const { items } = core.listNotifications(current)
  const statuses = results.map(r => r.status).sort()
  t.diagnostic(JSON.stringify({ statuses, used, limit, notifications: items.length }))
  assert.deepEqual(statuses, repeated ? [200, 200, 201] : [201, 402, 402])
  assert.deepEqual({ used, limit, remaining }, { used: 2, limit: 2, remaining: 0 })
  assert.equal(items.length, 2)
  const created = results.find(r => r.status === 201)
  assert.ok(items.some(item => item.id === created.id))
  for (const result of results) {
    if (result.status === 402) assert.equal(result.code, 'quota_exceeded')
    else {
      assert.equal(result.id, created.id)
      assert.equal(result.replayed, result.status === 200)
    }
  }
}

test('Quota SQLite — trois processus et un dernier créneau', { timeout: 18000 }, t => race(t))
test('Quota SQLite — trois envois du même événement, deux rejeux et un seul décompte',
  { timeout: 18000 }, t => race(t, { repeated: true }))
test('Quota SQLite — plan réduit après authentification des trois processus',
  { timeout: 18000 }, t => race(t, { downgrade: true }))
