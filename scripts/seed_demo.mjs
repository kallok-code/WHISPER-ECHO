#!/usr/bin/env node
/* Chaque exécution dispose de sa propre base. Aucune clé dans la sortie CLI. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCore, VERSION } from '../src/core.mjs'

const dataDir = mkdtempSync(join(tmpdir(), 'whisper-demo-'))
const db = join(dataDir, 'whisper.db')
const keysFile = join(dataDir, 'demo-keys.json')
try {
  const core = createCore({ dbPath: db, adminKey: null, webhookTargets: [], quiet: true })
  try {
    const issued = {}
    for (const [name, plan] of [['hermes', 'pro'], ['cline', 'pro'], ['gps', 'pro']]) {
      const created = core.createKey({ name, plan })
      issued[name] = created.token
      const identity = core.resolveIdentity(created.token).identity
      if (name === 'hermes') {
        core.createNotification(identity, { source: 'hermes', title: 'Audit des crons terminé', body: 'Les vérifications fictives sont terminées.', level: 'success', tags: ['hermes', 'demo'] }, {})
      } else if (name === 'cline') {
        core.createNotification(identity, { source: 'cline', title: 'Approbation requise', body: 'Cline demande l’écriture de 3 fichiers dans le dépôt.', level: 'warning', tags: ['cline', 'demo'] }, {})
      } else if (name === 'gps') {
        core.createNotification(identity, { source: 'gps', title: 'GPS · Arrivée au bureau', body: 'Arrivée fictive au point de démonstration', level: 'info', tags: ['gps', 'demo'], data: { event: 'arrival' } }, {})
      }
    }
    writeFileSync(keysFile, JSON.stringify(issued) + '\n', { flag: 'wx', mode: 0o600 })
  } finally { core.close() }
  console.log(JSON.stringify({
    service: 'whisper-echo', version: VERSION, data_dir: dataDir, db, keys_file: keysFile,
    hint: 'Pour la démo seule, lancer le serveur avec WHISPER_DATA_DIR=data_dir, sans WHISPER_DB. Garder le fichier de clés privé et supprimer ce dossier temporaire après usage.'
  }, null, 2))
} catch (error) {
  rmSync(dataDir, { recursive: true, force: true })
  throw error
}
