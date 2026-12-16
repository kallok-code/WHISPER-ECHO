// Fenêtre dédiée du pilote. Les commandes ne sont pas exposées sur le serveur.
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { openPilot } from '../src/pilot.mjs'

import { dailyLocation } from '../src/daily.mjs'

function browse(url) {
  if (process.platform !== 'win32' || !process.stdin.isTTY || !process.env.SystemRoot) return
  const opener = spawn(join(process.env.SystemRoot,'explorer.exe'), [url], {stdio:'ignore',windowsHide:true})
  opener.on('error',()=>console.log('Ouvre manuellement le lien local ci-dessus.'))
  opener.unref()
}

export async function consolePilot(profile) {
  const pilot = await openPilot(profile, { daily: dailyLocation(profile), warn: console.warn, runHermes:async options=>{
    const { runHermes } = await import('./pilot-hermes.mjs')
    return runHermes(options)
  }})
  const rl = createInterface({input:process.stdin, terminal:false, crlfDelay:Infinity})
  let stopping=false
  const close=()=>{stopping=true; rl.close()}
  process.once('SIGINT',close)
  process.once('SIGTERM',close)
  console.log('\nWHISPER · ECHO    /    Pilote local\n')
  if (pilot.daily) console.log('Hermes quotidien actif · '+pilot.daily.stats.accepted+' signal(s) importé(s) au démarrage.')
  console.log('Navigateur    '+pilot.url)
  console.log('Code unique   '+pilot.code+'   (2 min)')
  console.log('\nSaisis le code dans la page locale, puis choisis une lettre et Entrée.')
  console.log('T   Envoyer un exemple local       N   Nouveau code')
  console.log('H   Essai Hermes local (Windows)   O   Ouvrir le navigateur')
  console.log('Q   Quitter et conserver la boîte\n')
  browse(pilot.url)
  try {
    for await (const line of rl) {
      if (stopping) break
      const key=line.trim().toUpperCase()
      if (key === 'Q') break
      if (key === 'O') browse(pilot.url)
      else if (key === 'N') console.log('Code unique   '+pilot.renew()+'   (2 min)')
      else if (key === 'T') { pilot.example(); console.log('Exemple enregistré.') }
      else if (key === 'H' && !process.stdin.isTTY) console.log('Hermes exige une console interactive.')
      else if (key === 'H') {
        console.log('Un tour Hermes local dans un profil temporaire. Attends la fin avant de quitter.')
        try { console.log('HERMES_OK '+JSON.stringify(await pilot.hermes())) }
        catch { console.log('HERMES_INCOMPLET — vérifier le profil local, Ollama et les événements reçus avant tout nouvel essai.') }
      } else if (key) console.log('Choisis T, H, N, O ou Q.')
    }
  } finally {
    rl.close()
    process.off('SIGINT',close)
    process.off('SIGTERM',close)
    await pilot.stop()
    console.log('Pilote fermé.')
  }
}
