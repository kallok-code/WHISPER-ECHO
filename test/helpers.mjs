import { createCore } from '../src/core.mjs'
import { createWhisperServer } from '../src/server.mjs'
import { loadPlans } from '../src/plans.mjs'

export const ADMIN = 'wadm_test_admin_key_0123456789abcdef'

export async function startServer(options = {}) {
  const plans = options.plans || loadPlans()
  const core = createCore({
    dbPath: ':memory:',
    plans,
    webhookTargets: options.webhookTargets,
    allowLoopbackForTests: options.allowLoopbackForTests,
    adminKey: options.adminKey ?? ADMIN,
    quiet: true
  })
  const app = createWhisperServer(core, {
    quiet: true,
    telegramLimit: options.telegramLimit,
    telegramSecret: options.telegramSecret,
    telegramKey: options.telegramKey
  })
  const address = await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${address.port}`
  return {
    core, app, base, port: address.port,
    async close() { await app.close(); core.close() }
  }
}

export async function request(base, path, { method = 'GET', token, body, headers = {}, rawBody } = {}) {
  const init = { method, headers: { ...headers }, redirect: 'error' }
  if (token) init.headers.authorization = `Bearer ${token}`
  if (rawBody !== undefined) {
    init.body = rawBody
    if (!init.headers['content-type']) init.headers['content-type'] = 'application/json'
  } else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers['content-type'] = 'application/json'
  }
  const response = await fetch(base + path, init)
  const text = await response.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* not json */ }
  return { status: response.status, json, text, headers: response.headers }
}

export async function createKey(base, { name = 'test', plan = 'free', scopes } = {}) {
  const body = { name, plan }
  if (scopes) body.scopes = scopes
  const res = await request(base, '/v1/admin/keys', { method: 'POST', token: ADMIN, body })
  if (res.status !== 201) throw new Error(`createKey failed: ${res.status} ${res.text}`)
  return res.json
}

export function clonePlans() {
  return JSON.parse(JSON.stringify(loadPlans()))
}
