#!/usr/bin/env node
// Node 24+. Banc local facultatif. Afficher d'abord les seuils avec --targets.
// Le client HTTP et le serveur utilisent le même processus. Aucune clé persistante.
import assert from 'node:assert/strict'
import { Agent, request } from 'node:http'
import { backup } from 'node:sqlite'
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createCore, VERSION } from '../src/core.mjs'
import { generateAdminKey } from '../src/security.mjs'
import { createWhisperServer } from '../src/server.mjs'

const targets = {
  protocol: 'whisper.local.market.v1', timeoutMs: 90000, requestTimeoutMs: 5000,
  plans: { free: [200, 30], pro: [5000, 120], business: [50000, 600], premium: [500000, 3000] },
  planUnits: ['monthlyNotifications', 'requestsPerMinute'],
  http: { clientsPerPlan: 5, cyclesPerClient: 5, concurrency: 1,
    cycle: ['create', 'replay', 'read', 'markRead'], samplesPerPlan: 100,
    maxMs: { p50: 25, p95: 100, p99: 250 }, maxErrors: 0 },
  sse: { plan: 'premium', connections: 1, events: 100, maxErrors: 0,
    maxMs: { p50: 50, p95: 150, p99: 500 } },
  quantile: 'nearest-rank', quotaFixture: 'SQLite usage initialized to monthly limit minus one',
  clock: 'synthetic UTC month, advancing monotonic offset except fixed minute for rate check',
  rate: { plan: 'free', firstRejection: 31, expected: 429, nextMinute: 200 },
  backup: 'online SQLite backup, independent restore'
}
if (process.argv[2] === '--targets') {
  console.log(JSON.stringify(targets))
  process.exit(0)
}

const started = performance.now()
const deadline = AbortSignal.timeout(targets.timeoutMs)
const report = {
  version: VERSION, node: process.version, platform: process.platform,
  scope: 'DEV / loopback / synthetic / no billing', startedAt: new Date().toISOString(),
  targets, checks: {}, quotas: {}, http: {}, sse: null, requests: 0, expectedRefusals: {},
  cleanup: false, status: 'FAIL'
}
const admin = generateAdminKey()
const agent = new Agent({ keepAlive: true })
let stage = 'initialization'
let dir, core, app, port, fixedMinute
// Horloge de service synthétique pour éviter un changement de période pendant le test.
// Les durées client sont mesurées avec performance.now(), sans accélération.
const now = () => new Date(fixedMinute ?? (Date.UTC(2030, 0, 15, 12) + performance.now() - started))
async function open(dbPath) {
  core = createCore({ dbPath, adminKey: admin, now, quiet: true, webhookTargets: [] })
  app = createWhisperServer(core, { quiet: true, corsOrigins: [], telegramSecret: '', telegramKey: '' })
  const address = await app.listen(0, '127.0.0.1')
  port = address.port
  assert.equal((await call(null, '/ready')).status, 'ready')
  assert.equal(core.store.get('PRAGMA integrity_check').integrity_check, 'ok')
}
async function close() {
  try {
    if (app) await app.close()
  } finally {
    app = null
    await core?.close()
    core = null
  }
}

// Transport direct, port éphémère imposé, aucun suivi de redirection.
function send(token, path, method, body, idem, stream = false) {
  deadline.throwIfAborted()
  const headers = {}
  if (token) headers.authorization = 'Bearer ' + token
  if (idem) headers['Idempotency-Key'] = idem
  if (body !== undefined) headers['content-type'] = 'application/json'
  const signal = stream ? deadline : AbortSignal.any([deadline, AbortSignal.timeout(targets.requestTimeoutMs)])
  report.requests++
  return new Promise((resolve, reject) => {
    const req = request({ agent, hostname: '127.0.0.1', port, path, method, headers, signal }, resolve)
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}
async function call(token, path, method = 'GET', body, expected = 200, idem, timings) {
  const start = performance.now()
  const res = await send(token, path, method, body, idem)
  let raw = ''
  res.setEncoding('utf8')
  for await (const chunk of res) raw += chunk
  const result = JSON.parse(raw)
  if (timings) timings.push(performance.now() - start)
  if (res.statusCode !== expected) {
    report.httpMismatch = { expected, actual: res.statusCode, method, requestIndex: report.requests }
    assert.fail('Unexpected HTTP status')
  }
  if (expected >= 400) report.expectedRefusals[expected] = (report.expectedRefusals[expected] || 0) + 1
  if (expected === 429) assert.ok(Number(res.headers['retry-after']) > 0)
  if (expected === 200 && idem) assert.equal(res.headers['idempotent-replayed'], 'true')
  return result
}
const issue = plan => call(admin, '/v1/admin/keys', 'POST', { name: 'local-qa', plan }, 201)
const create = (token, idem, status = 201, timing) =>
  call(token, '/v1/notifications', 'POST', { source: 'hermes', title: 'Essai local' }, status, idem, timing)
const detail = id => '/v1/notifications/' + id
const setPlan = (id, plan, status = 200, token = admin) =>
  call(token, '/v1/admin/keys/' + id + '/plan', 'POST', { plan }, status)

function summarize(samples, limits) {
  const times = [...samples].sort((a, b) => a - b)
  const summary = { samples: times.length, errors: 0, pass: true }
  for (const [name, bound] of Object.entries(limits)) {
    const ms = times[Math.ceil(times.length * Number(name.slice(1)) / 100) - 1]
    summary[name + 'Ms'] = Number(ms.toFixed(3))
    if (ms > bound) summary.pass = false
  }
  return summary
}

async function quota(plan, limit) {
  const owner = await issue(plan)
  const usage = () => call(owner.token, '/v1/usage')
  const period = (await usage()).period
  // Fixture limitée à la base jetable. Aucun tarif ni plafond de production modifié.
  core.store.run('INSERT INTO usage (key_id,period,count) VALUES (?,?,?)', [owner.key.id,period,limit-1])
  assert.equal((await usage()).remaining, 1)
  const first = await create(owner.token, 'hermes:limit')
  assert.equal((await create(owner.token, 'hermes:limit', 200)).id, first.id)
  const denied = await create(owner.token, 'hermes:blocked', 402)
  assert.equal(denied.error.code, 'quota_exceeded')
  const last = await usage()
  assert.equal(last.remaining, 0)
  assert.equal(last.used, limit)
  assert.equal((await call(owner.token, '/v1/notifications')).count, 1)
  report.quotas[plan] = { used: last.used, remaining: last.remaining, replay: true, blocked: 402 }
  return { ...owner, first }
}

async function transitions(owner) {
  const { token, key, first } = owner
  const other = await issue('pro')
  assert.equal((await setPlan(key.id, 'premium', 403, other.token)).error.code, 'admin_required')
  assert.equal((await setPlan(key.id, 'invalid', 422)).error.code, 'validation_error')
  assert.equal((await call(token, '/v1/me')).key.plan, 'free')
  const row = await create(other.token, 'hermes:limit')
  assert.notEqual(row.id, first.id)
  assert.equal((await call(other.token, '/v1/notifications')).count, 1)
  await call(other.token, detail(first.id), 'GET', undefined, 404)
  await call(other.token, detail(first.id), 'PATCH', { read: true }, 404)
  assert.equal((await call(token, detail(first.id))).read, false)
  report.checks.isolation = true
  const sequence = ['free']
  let used = targets.plans.free[0]
  for (const plan of ['pro', 'business', 'premium', 'business', 'pro', 'free']) {
    assert.equal((await setPlan(key.id, plan)).key.plan, plan)
    const me = await call(token, '/v1/me')
    assert.equal(me.key.plan, plan)
    assert.equal(me.usage.limit, targets.plans[plan][0])
    assert.equal(me.usage.used, used)
    if (plan !== 'free') {
      await create(token, 'hermes:change:' + sequence.length)
      used++
    } else {
      assert.equal(me.usage.remaining, 0)
      await create(token, 'hermes:over', 402)
    }
    sequence.push(plan)
  }
  assert.equal((await call(token, '/v1/usage')).used, used)
  report.checks.roundTrip = sequence
  return other
}

async function verifyRate() {
  const { plan, firstRejection, expected, nextMinute } = targets.rate
  const { token } = await issue(plan)
  fixedMinute = Date.UTC(2030, 0, 15, 12, 5)
  try {
    for (let i = 1; i < firstRejection; i++) await call(token, '/v1/usage')
    const denied = await call(token, '/v1/usage', 'GET', undefined, expected)
    assert.equal(denied.error.code, 'rate_limited')
    fixedMinute += 60000
    assert.equal((await call(token, '/v1/usage', 'GET', undefined, nextMinute)).used, 0)
    report.checks.rateBoundary = true
  } finally { fixedMinute = undefined }
}

async function latencyPlan(plan) {
  const timings = []
  const config = targets.http
  try {
    for (let c = 0; c < config.clientsPerPlan; c++) {
      const { token } = await issue(plan)
      assert.equal((await call(token, '/v1/me')).key.plan, plan)
      for (let i = 0; i < config.cyclesPerClient; i++) {
        const idem = 'hermes:bench:' + i
        const created = await create(token, idem, 201, timings)
        assert.equal((await create(token, idem, 200, timings)).id, created.id)
        const path = detail(created.id)
        const fetched = await call(token, path, 'GET', undefined, 200, null, timings)
        assert.equal(fetched.id, created.id)
        assert.equal(fetched.read, false)
        assert.equal((await call(token, path, 'PATCH', { read: true }, 200, null, timings)).read, true)
      }
      assert.equal((await call(token, '/v1/usage')).used, config.cyclesPerClient)
    }
    assert.equal(timings.length, config.samplesPerPlan)
    report.http[plan] = summarize(timings, config.maxMs)
  } catch (error) {
    report.http[plan] = { samples: timings.length, errors: 1, pass: false, stoppedAtFirstError: true }
    throw error
  }
}

async function stableStream() {
  const { token, key } = await issue(targets.sse.plan)
  const other = await issue('free')
  const { ticket } = await call(token, '/v1/stream/ticket', 'POST', undefined, 201)
  const start = performance.now()
  const res = await send(null, '/v1/stream?ticket=' + encodeURIComponent(ticket), 'GET', undefined, null, true)
  const samples = []
  const received = []
  const expected = []
  try {
    assert.equal(res.statusCode, 200)
    res.setEncoding('utf8')
    let buffer = ''
    const ended = new Promise((resolve, reject) => {
      res.on('data', chunk => {
        buffer += chunk
        let end
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          if (frame.startsWith(':')) continue
          const data = /^data: (.+)$/m.exec(frame)?.[1]
          received.push({ kind: /^event: (.+)$/m.exec(frame)?.[1],
            id: /^id: (.+)$/m.exec(frame)?.[1], data, at: performance.now() })
        }
      })
      res.once('end', resolve)
      res.once('error', reject)
    })
    ended.catch(() => {}) // Un arrêt anticipé reste observé même avant le dernier await.
    await create(other.token, 'hermes:foreign')
    for (let i = 0; i < targets.sse.events; i++) {
      const at = performance.now()
      const idem = 'hermes:live:' + i
      const n = await create(token, idem)
      expected.push({ id: n.id, at })
      if (i % 10 === 0) assert.equal((await create(token, idem, 200)).id, n.id)
    }
    await call(admin, '/v1/admin/keys/' + key.id + '/revoke', 'POST')
    await ended
    assert.equal((await call(token, '/v1/me', 'GET', undefined, 401)).error.code, 'key_revoked')
    assert.equal(received.shift()?.kind, 'ready')
    assert.equal(received.length, expected.length)
    for (let i = 0; i < expected.length; i++) {
      assert.equal(received[i].kind, 'notification')
      assert.equal(received[i].id, expected[i].id)
      const payload = JSON.parse(received[i].data)
      assert.equal(payload.id, expected[i].id)
      assert.equal(payload.source, 'hermes')
      assert.equal(payload.title, 'Essai local')
      samples.push(received[i].at - expected[i].at)
      assert.ok(samples[i] >= 0)
    }
    report.sse = { ...summarize(samples, targets.sse.maxMs),
      durationMs: Math.round(performance.now() - start), ordered: true, endOnRevoke: true }
  } catch (error) {
    report.sse = { samples: samples.length, errors: 1, pass: false, stoppedAtFirstError: true }
    throw error
  } finally { res.destroy() }
}

async function run() {
  dir = await mkdtemp(join(tmpdir(), 'whisper-market-'))
  const db = join(dir, 'qa.sqlite')
  const snapshot = join(dir, 'snapshot.sqlite')
  const restored = join(dir, 'restored.sqlite')
  await open(db)
  stage = 'catalog'
  const catalog = await call(null, '/v1/plans')
  assert.deepEqual(Object.fromEntries(catalog.plans.map(p => [p.id, [p.quota_month,p.rate_per_minute]])), targets.plans)
  report.checks.catalog = true
  let free
  for (const [plan, [limit]] of Object.entries(targets.plans)) {
    stage = 'quota.' + plan
    const account = await quota(plan, limit)
    if (plan === 'free') free = account
  }
  stage = 'plan-change'
  const isolated = await transitions(free)
  for (const plan of Object.keys(targets.plans)) {
    stage = 'http.' + plan
    await latencyPlan(plan)
  }
  stage = 'sse'
  await stableStream()
  stage = 'backup'
  const token = isolated.token
  const baseline = await call(token, '/v1/notifications')
  const usage = await call(token, '/v1/usage')
  await backup(core.store.raw, snapshot)
  assert.ok((await stat(snapshot)).size > 0)
  const later = await create(token, 'hermes:after-backup')
  await setPlan(isolated.key.id, 'business')
  await close()
  stage = 'reopen'
  await open(db)
  assert.equal((await call(token, detail(later.id))).id, later.id)
  assert.equal((await call(token, '/v1/me')).key.plan, 'business')
  report.checks.reopen = true
  await close()
  stage = 'restore'
  await copyFile(snapshot, restored)
  await open(restored)
  assert.deepEqual(await call(token, '/v1/notifications'), baseline)
  assert.deepEqual(await call(token, '/v1/usage'), usage)
  assert.equal((await call(token, '/v1/me')).key.plan, 'pro')
  await call(token, detail(later.id), 'GET', undefined, 404)
  assert.equal((await create(token, 'hermes:limit', 200)).id, baseline.items[0].id)
  assert.deepEqual(await call(token, '/v1/usage'), usage)
  report.checks.restored = true
  stage = 'rate'
  await verifyRate()
  for (const table of ['webhooks', 'webhook_outbox', 'webhook_deliveries', 'webhook_dead_letters']) {
    assert.equal(core.store.get('SELECT COUNT(*) AS n FROM ' + table).n, 0)
  }
  report.checks.emptyWebhookTablesOnRestore = true
  stage = 'thresholds'
  assert.ok(report.sse.pass && Object.values(report.http).every(series => series.pass))
  report.status = 'PASS_LOCAL'
}

try { await run() } catch (error) {
  report.failure = { stage, type: error.name }
} finally {
  agent.destroy()
  try { await close() } catch { report.status = 'FAIL'; report.shutdownFailed = true }
  try {
    if (dir) {
      await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
      await assert.rejects(stat(dir), { code: 'ENOENT' })
    }
    report.cleanup = true
  } catch { report.status = 'FAIL' }
  report.durationMs = Math.round(performance.now() - started)
  console.log(JSON.stringify(report))
  if (report.status !== 'PASS_LOCAL') process.exitCode = 1
}
