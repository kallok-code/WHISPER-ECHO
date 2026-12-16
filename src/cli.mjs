#!/usr/bin/env node
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configuredTargets, validateTargets } from './webhook-policy.mjs'
import { createCore, VERSION, deliveryAttempts } from './core.mjs'
import { createWhisperServer } from './server.mjs'
import { generateAdminKey } from './security.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

export async function start(options = {}) {
  const webhookAttempts = deliveryAttempts(options.webhookAttempts ?? process.env.WHISPER_WEBHOOK_ATTEMPTS)
  const webhookTargets = options.webhookTargets === undefined
    ? configuredTargets(process.env.WHISPER_WEBHOOK_TARGETS) : validateTargets(options.webhookTargets)
  const port = Number.parseInt(options.port ?? process.env.WHISPER_PORT ?? '8788', 10)
  const host = options.host ?? process.env.WHISPER_HOST ?? '127.0.0.1'
  const dataDir = resolve(options.dataDir ?? process.env.WHISPER_DATA_DIR ?? join(ROOT, 'data'))
  const dbPath = options.dbPath ?? process.env.WHISPER_DB ?? join(dataDir, 'whisper.db')
  mkdirSync(dataDir, { recursive: true })

  let adminKey = options.adminKey ?? process.env.WHISPER_ADMIN_KEY
  let adminKeyFile = null
  const persisted = join(dataDir, 'admin.key')
  if (!adminKey) {
    if (existsSync(persisted)) {
      adminKey = readFileSync(persisted, 'utf8').trim()
    } else {
      adminKey = generateAdminKey()
      writeFileSync(persisted, adminKey + '\n', { mode: 0o600 })
    }
    adminKeyFile = persisted
  }

  const core = createCore({
    dbPath,
    webhookTargets, webhookAttempts,
    adminKey,
    quiet: options.quiet ?? false
  })
  const app = createWhisperServer(core, {
    quiet: options.quiet ?? false,
    telegramSecret: options.telegramSecret,
    telegramKey: options.telegramKey,
    requestLog: options.requestLog ?? (process.env.WHISPER_REQUEST_LOG === '1' ? event => console.log(JSON.stringify(event)) : undefined),
    corsOrigins: options.corsOrigins
  })
  const address = await app.listen(port, host)
  const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${address.port}`

  async function stop() {
    await app.close()
    core.close()
  }

  return { core, app, address, dbPath, port: address.port, url, adminKey, adminKeyFile, stop }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const boot = await start()
  console.log(JSON.stringify({
    service: 'whisper-echo',
    version: VERSION,
    url: boot.url,
    data: boot.dbPath ?? undefined,
    admin_key_file: boot.adminKeyFile,
    admin_key_ephemeral: !boot.adminKeyFile,
    started_at: new Date().toISOString()
  }))
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      await boot.stop()
      process.exit(0)
    })
  }
}
