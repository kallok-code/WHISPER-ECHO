import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readdirSync, lstatSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createCore } from './core.mjs'
import { createWhisperServer } from './server.mjs'
import { createPairing } from './pairing.mjs'

import { connectDaily } from './daily.mjs'

const marker = 'WHISPER-ECHO-PILOT/1'
const roles = ['notify:read','notify:write','stream','chat']
function claim(profile) {
  mkdirSync(profile, {recursive:true, mode:0o700})
  const entries = readdirSync(profile)
  if (lstatSync(profile).isSymbolicLink() || entries.some(name => lstatSync(join(profile,name)).isSymbolicLink())) {
    throw new Error('Le pilote attend un dossier local sans lien')
  }
  if (entries.some(name => !/^(?:pilot\.txt|(?:lease|pilot)\.sqlite(?:-wal|-shm|-journal)?)$/.test(name))) {
    throw new Error('Dossier existant non reconnu')
  }
  const label = join(profile,'pilot.txt')
  if (!entries.length) writeFileSync(label, marker, {flag:'wx', mode:0o600})
  if (!existsSync(label) || readFileSync(label,'utf8') !== marker) throw new Error('Dossier existant non reconnu')
  const fresh = entries.length === 0
  if (!fresh && !existsSync(join(profile, 'pilot.sqlite'))) throw new Error('Profil incomplet. Restaurer une copie contrôlée.')
  // Verrou propre à ce profil, libéré par SQLite même après la perte du processus.
  const lease = new DatabaseSync(join(profile,'lease.sqlite'))
  try { lease.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;') }
  catch { lease.close(); throw new Error('Ce profil est déjà utilisé ou verrouillé') }
  return {lease, fresh}
}

export async function openPilot(directory, options = {}) {
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('Dossier privé requis')
  const profile = resolve(directory)
  const {lease, fresh} = claim(profile)
  let core, app, daily, closed=false, account, access
  async function stop() {
    if (closed) return
    closed=true
    try { daily?.close(); await app?.close() }
    finally {
      try { core?.close() } finally { lease.close() }
    }
  }
  try {
    const dbPath = join(profile,'pilot.sqlite')
    if (!fresh) {
      const check = new DatabaseSync(dbPath, {readOnly:true})
      try {
        const owners = check.prepare('SELECT name, status, scopes FROM api_keys LIMIT 2').all()
        const [owner] = owners
        const scopes = JSON.parse(owner?.scopes ?? '[]')
        if (owners.length !== 1 || owner.name !== 'Mon pilote' || owner.status !== 'active' ||
            !Array.isArray(scopes) || scopes.length !== roles.length || !roles.every(s=>scopes.includes(s))) {
          throw new Error('Profil à contrôler. Aucune réactivation automatique.')
        }
      } finally { check.close() }
    }
    core = createCore({dbPath, adminKey:null, webhookTargets:[]})
    const keys = core.listKeys()
    if (fresh && !keys.length) {
      const init = core.createKey({name:'Mon pilote', plan:'business', scopes:roles})
      account = init.key.id
      access = init.token
    } else {
      const [prior] = keys
      if (keys.length !== 1 || prior.name !== 'Mon pilote' || prior.status !== 'active' ||
          prior.scopes.length !== roles.length || roles.some(scope=>!prior.scopes.includes(scope))) {
        throw new Error('Profil à contrôler. Aucune réactivation automatique.')
      }
      account = prior.id
      access = core.rotateKey(account).token
    }
    // Le code à usage unique expire en deux minutes. Une nouvelle association retire
    // l’accès précédent, ferme le flux et conserve le même propriétaire de la boîte.
    let paired = false
    function issue() {
      if (closed) throw new Error('Pilote fermé')
      if (paired) access = core.rotateKey(account).token
      paired = true
      return access
    }
    const pairing = createPairing(issue)
    app = createWhisperServer(core, {pairing, quiet:true, corsOrigins:[], telegramKey:'', telegramSecret:''})
    const {port} = await app.listen(0,'127.0.0.1')
    const url = 'http://127.0.0.1:' + port + '/?pilot=1'
    const example = () => {
      if (closed) throw new Error('Pilote fermé')
      return core.createNotification(core.resolveIdentity(access).identity, {
        title:'Essai du pilote', source:'system', body:'Message local de vérification. Tu peux le marquer comme lu ou le rejeter.',
        level:'success',tags:['essai']
      }).notification
    }
    const handle = {url, code:pairing.renew(), renew:pairing.renew, example, stop}
    if (options.daily) {
      daily = connectDaily(options.daily, (event, idempotencyKey) =>
        core.createNotification(core.resolveIdentity(access).identity,event,{idempotencyKey}), options.warn)
      handle.daily = daily
    }
    if (options.runHermes) handle.hermes = () => {
      if (closed) throw new Error('Pilote fermé')
      return options.runHermes({port,token:access})
    }
    return handle
  } catch (error) { await stop(); throw error }
}
