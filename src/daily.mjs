// Pont local volontaire. Aucun accès HTTP, jeton ou texte libre dans cette file.
import { DatabaseSync } from 'node:sqlite'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, isAbsolute, basename, dirname } from 'node:path'

const phases = new Map([
  ['started',['Tour démarré','info']], ['completed',['Tour terminé','success']],
  ['cancelled',['Tour annulé','warning']], ['failed',['Échec du tour','critical']],
  ['unknown',['Issue indéterminée','warning']]
])
export function dailyLocation(profile, local = process.platform === 'win32' && process.env.LOCALAPPDATA) {
  if (!local || !isAbsolute(local) || /^[\\/]{2}/.test(local)) return
  const root=join(local,'WhisperEcho','Hermes-v1')
  const receipt=join(root,'owner.json')
  if (!existsSync(receipt)) return
  if (!lstatSync(receipt).isFile() || lstatSync(receipt).size>4096 ||
      realpathSync(root)!==resolve(root)) throw new Error('Dossier Hermes local non reconnu')
  const owner=JSON.parse(readFileSync(receipt,'utf8'))
  if (owner.version!==1 || owner.profile!==resolve(profile)) return
  return {file:join(root,'daily.sqlite'), active:()=>existsSync(receipt) &&
    JSON.parse(readFileSync(receipt,'utf8')).profile===resolve(profile)}
}

export function connectDaily({file, active=()=>true}, accept, warn=()=>{}) {
  if (!isAbsolute(file) || basename(file)!=='daily.sqlite' || /^[\\/]{2}/.test(file) ||
      !lstatSync(file).isFile() || realpathSync(dirname(file))!==resolve(dirname(file))) {
    throw new Error('File locale non reconnue')
  }
  const db = new DatabaseSync(file)
  const stats = {accepted:0, replayed:0, rejected:0, expired:0, retries:0}
  let timer, closed=false, announced=false
  function close() {
    if (closed) return
    closed=true
    clearInterval(timer)
    db.close()
  }
  try {
    db.exec('PRAGMA busy_timeout=35; PRAGMA trusted_schema=OFF')
    if (db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND NOT(type='table' AND name='whisper_events')").get().n) {
      throw new Error('File dédiée requise')
    }
    const read = db.prepare("SELECT id,uid,phase,seq,expires FROM whisper_events WHERE scope='daily-v1' ORDER BY id LIMIT 16")
    const ack = db.prepare("DELETE FROM whisper_events WHERE id=? AND scope='daily-v1' AND uid IS ? AND seq IS ? AND phase IS ? AND expires IS ?")
    function poll() {
      if (closed) return
      try {
        if (!active()) {close();return}
        for (const row of read.all()) {
          const {id,uid,phase,seq,expires} = row
          const now = Math.floor(Date.now()/1000)
          if (typeof uid!=='string' || !/^[a-f0-9]{32}$/.test(uid) || !phases.has(phase) ||
              seq!==(phase==='started'?1:2) || !Number.isSafeInteger(expires) || expires>now+86400+60) {
            stats.rejected++
          } else if (expires<=now) stats.expired++
          else {
            const [body,level]=phases.get(phase)
            const result=accept({source:'hermes',title:'Hermes · '+uid.slice(0,8),body,level,
              data:{task_id:uid,phase,seq}},'hermes:'+uid+':'+seq)
            if (result?.status!==201 && !(result?.status===200 && result.replayed)) throw new Error('Importer à nouveau')
            stats[result.replayed?'replayed':'accepted']++
          }
          // Après le COMMIT de la boîte. Une coupure ici sera dédupliquée au prochain tour.
          ack.run(id,uid,seq,phase,expires)
        }
        announced=false
      } catch {
        stats.retries++
        if (!announced) warn('Import Hermes en attente. Vérifie la file locale et le quota.')
        announced=true
      }
    }
    timer=setInterval(poll,500)
    timer.unref()
    poll()
    return {poll,close,stats}
  } catch (e) {close();throw e}
}
