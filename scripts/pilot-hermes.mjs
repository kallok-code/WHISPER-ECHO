// Appel explicite du menu H uniquement. Aucun effet lors de l'import.
import { spawn } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseApiKey } from '../src/security.mjs'

const script = fileURLToPath(new URL('./qa-hermes-turn.py', import.meta.url))
const model = 'llama3.2:latest'

async function localJson(port, route, token, timeout = 3000) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    headers: token ? { authorization: 'Bearer ' + token } : {},
    redirect: 'error', signal: AbortSignal.timeout(timeout)
  })
  if (!response.ok) throw new Error()
  return response.json()
}

function turn(python, env, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-B', script], {
      cwd, env, windowsHide: true, timeout: 100000, stdio: ['ignore', 'pipe', 'ignore']
    })
    let buffer = ''
    let verified = !env.WE_QA_DAILY_PLUGIN
    let registered = false
    let local = false
    let resultCount = 0
    let summary
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      const lines = (buffer + chunk).split(/\r?\n/)
      buffer = lines.pop().slice(-8192)
      for (const line of lines) {
        if (!line.startsWith('WHISPER_QA ') || line.length > 8192) continue
        let row
        try { row = JSON.parse(line.slice(11)) } catch { continue }
        if (row?.stage === 'daily' && row.verified === true && row.http === false) verified = true
        if (row?.stage === 'discovery' && row.registered) {
          registered = row.registered.pre_llm_call > 0 && row.registered.on_session_end > 0
        }
        if (row?.stage === 'init' && row.tools === 0 && row.model === model) local = true
        if (row?.stage === 'result') {
          resultCount++
          if (row.success === true && row.answer42 === true && row.iterations === 1 &&
              row.error === false && !row.interrupted) {
            summary = { answer42: row.answer42, iterations: row.iterations }
          }
        }
      }
    })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0 && verified && registered && local && resultCount === 1 && summary) resolve(summary)
      else reject(new Error())
    })
  })
}

export async function runHermes({ port, token, dailyPlugin }) {
  let temp
  let stage = 'vérification du poste Windows et du profil Hermes'
  try {
    const home = process.env.HERMES_HOME
    if (process.platform !== 'win32' || !home || !isAbsolute(home) || !/^[a-z]:[\\/]/i.test(home) ||
        !/^[a-z]:[\\/]/i.test(tmpdir())) throw new Error()
    const root = join(home, 'hermes-agent')
    const daily = dailyPlugin !== undefined
    if (daily && (typeof dailyPlugin !== 'string' || !/^[a-z]:[\\/]/i.test(dailyPlugin) ||
        relative(join(home, 'plugins', 'whisper-echo'), dailyPlugin) !== '' ||
        !/^[a-z]:[\\/]/i.test(process.env.LOCALAPPDATA || ''))) throw new Error()
    const python = join(root, 'venv', 'Scripts', 'python.exe')
    if (!(await stat(python)).isFile()) throw new Error()
    stage = 'vérification du modèle Ollama déjà installé'
    const { models } = await localJson(11434, '/api/tags')
    if (!models.some(m => m.name === model && m.size > 1_000_000_000 && !m.remote_host && !m.remote_model)) {
      throw new Error()
    }
    stage = 'lecture de la boîte locale du pilote'
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 11434 || !parseApiKey(token)) throw new Error()
    // Trois arrivées suffisent pour refuser un lot concurrent de plus de deux.
    const recent = async timeout => {
      const { items } = await localJson(port, '/v1/notifications?source=hermes&limit=3', token, timeout)
      if (!Array.isArray(items) || items.some(item => item.source !== 'hermes' || !item.id)) throw new Error()
      return items
    }
    const previous = new Set((await recent()).map(item => item.id))
    stage = 'création du profil temporaire'
    temp = await mkdtemp(join(tmpdir(), 'we-hermes-'))
    const allowed = ['systemroot', 'windir', 'comspec', 'path', 'pathext', 'programfiles',
      'processor_architecture', 'number_of_processors']
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.includes(key.toLowerCase()))),
      HOME: temp, USERPROFILE: temp, APPDATA: temp, LOCALAPPDATA: temp, TEMP: temp, TMP: temp,
      HERMES_HOME: join(temp, 'profil'), WE_AGENT_ROOT: root, HERMES_DISABLE_LAZY_INSTALLS: '1',
      PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', NO_PROXY: '*',
      PIP_NO_INDEX: '1', UV_OFFLINE: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1'
    }
    if (daily) {
      env.WE_QA_DAILY_PLUGIN = dailyPlugin
      env.WE_QA_DAILY_QUEUE = join(process.env.LOCALAPPDATA, 'WhisperEcho', 'Hermes-v1', 'daily.sqlite')
    } else {
      env.WHISPER_HERMES_KEY = token
      env.WHISPER_PORT = String(port)
      env.WHISPER_HERMES_OUTBOX = join(temp, 'outbox.db')
    }
    stage = 'exécution du tour local sans outil'
    const startedAt = Date.now()
    const summary = await turn(python, env, temp)
    stage = 'contrôle de la file SQLite et des deux nouveaux événements'
    if (!daily && !(await stat(env.WHISPER_HERMES_OUTBOX)).size) throw new Error()
    const deadline = performance.now() + 5000
    let pair
    do {
      const remaining = Math.ceil(deadline - performance.now())
      if (daily && remaining <= 0) throw new Error()
      pair = (await recent(daily ? remaining : undefined)).filter(item => !previous.has(item.id)).reverse()
      if (!daily || pair.length >= 2) break
      await sleep(Math.max(0, Math.min(250, deadline - performance.now())))
    } while (performance.now() < deadline)
    if (pair.length !== 2 || pair[0].id === pair[1].id) throw new Error()
    const task = pair[0].data?.task_id
    if (typeof task !== 'string' || !/^[a-f0-9]{32}$/.test(task)) throw new Error()
    const phases = ['started', 'completed']
    for (const [index, item] of pair.entries()) {
      const data = item.data
      if (!(Date.parse(item.created_at) >= startedAt) || data?.task_id !== task ||
          Object.keys(data).sort().join(',') !== 'phase,seq,task_id' ||
          data.seq !== index + 1 || data.phase !== phases[index]) throw new Error()
    }
    return { ...summary, phases: pair.map(item => item.data.phase) }
  } catch {
    throw new Error(`Hermes non confirmé (${stage}). Aucun rejeu automatique du tour.`)
  } finally {
    if (temp) {
      try { await rm(temp, { recursive: true, force: true, maxRetries: 4 }) } catch {
        throw new Error('Nettoyage du profil pilote incomplet. Aucun rejeu automatique du tour.')
      }
    }
  }
}
