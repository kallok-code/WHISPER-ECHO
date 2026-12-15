#!/usr/bin/env node
/* Crée des clés et des échos de démonstration dans data/whisper.db (jamais commité). */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCore, VERSION } from '../src/core.mjs'
import { generateAdminKey } from '../src/security.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(ROOT, 'data')
mkdirSync(dataDir, { recursive: true })
const adminFile = join(dataDir, 'admin.key')
let adminKey = process.env.WHISPER_ADMIN_KEY
if (!adminKey) {
  if (existsSync(adminFile)) adminKey = readFileSync(adminFile, 'utf8').trim()
  else { adminKey = generateAdminKey(); writeFileSync(adminFile, adminKey + '\n', { mode: 0o600 }) }
}
const core = createCore({ dbPath: join(dataDir, 'whisper.db'), adminKey, quiet: true })
const issued = {}
for (const [name, plan] of [['hermes', 'pro'], ['cline', 'pro'], ['gps', 'pro']]) {
  const created = core.createKey({ name, plan })
  issued[name] = created.token
  const identity = core.resolveIdentity(created.token).identity
  if (name === 'hermes') {
    core.createNotification(identity, { source: 'hermes', title: 'Audit des crons terminé', body: '45 règles intactes, 4 routines corrigées.', level: 'success', tags: ['hermes', 'demo'] }, {})
  } else if (name === 'cline') {
    core.createNotification(identity, { source: 'cline', title: 'Approbation requise', body: 'Cline demande l’écriture de 3 fichiers dans le dépôt.', level: 'warning', tags: ['cline', 'demo'] }, {})
  } else if (name === 'gps') {
    core.createNotification(identity, { source: 'gps', title: 'GPS · Arrivée au bureau', body: '46.90630, -70.90600 · ±12 m', level: 'info', tags: ['gps', 'demo'], data: { lat: 46.9063, lon: -70.906, accuracy_m: 12, event: 'arrival' } }, {})
  }
}
console.log(JSON.stringify({
  service: 'whisper-echo', version: VERSION,
  db: core.store.raw ? join(dataDir, 'whisper.db') : join(dataDir, 'whisper.db'),
  admin_key_file: existsSync(adminFile) ? adminFile : null,
  keys: issued,
  hint: 'export WHISPER_KEY=<hermes>; curl -H "Authorization: Bearer $WHISPER_KEY" http://127.0.0.1:8788/v1/notifications'
}, null, 2))
core.close()
