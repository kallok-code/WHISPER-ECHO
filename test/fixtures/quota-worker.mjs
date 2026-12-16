// Un client par processus, une connexion SQLite indépendante. Aucune donnée en argument.
import { createCore } from '../../src/core.mjs'

let core
let owner
let key
function finish(message) {
  core?.close()
  process.send(message, () => process.disconnect())
}

process.on('message', async message => {
  try {
    if (message.phase === 'prepare') {
      const { dbPath, plans, at, token, idempotencyKey } = message
      core = createCore({ dbPath, plans, now: () => new Date(at) })
      owner = core.resolveIdentity(token).identity
      key = idempotencyKey
      process.send({ phase: 'ready', plan: owner.planId })
      return
    }
    if (message.phase !== 'create' || !owner) throw new Error('phase inattendue')
    // Terminer l'écriture IPC avant l'appel SQLite synchrone, y compris sous Windows.
    await new Promise((resolve, reject) => {
      process.send({ phase: 'entering' }, err => err ? reject(err) : resolve())
    })
    const result = core.createNotification(owner, { title: key }, { idempotencyKey: key })
    finish({ phase: 'result', status: result.status, id: result.notification.id, replayed: result.replayed })
  } catch (err) {
    finish({ phase: 'result', status: err.status, code: err.code || err.name })
  }
})
