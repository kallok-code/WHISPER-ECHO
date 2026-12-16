// Pont optionnel en lecture seule. Une seule tâche affichée, sans accès aux sessions Hermes.
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseApiKey } from '../../src/security.mjs'

const line = (input, max) => String(input ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, max)


const TASK_ID = /^[a-f0-9]{32}$/i
const PHASES = new Map([
  ['started', [1, 'Tâche démarrée', '▷']],
  ['completed', [2, 'Tâche terminée', '✓']],
  ['failed', [2, 'Échec de la tâche', '!']],
  ['cancelled', [2, 'Tâche annulée', '■']],
  ['unknown', [2, 'Issue indéterminée', '?']]
])
const unavailable = message => ({ etape: 'Hermes', message, pct: null })
const validTask = value => typeof value === 'string' && TASK_ID.test(value)
const nativeEvent = item => Object.hasOwn(item?.data ?? {}, 'task_id')
const validPhase = data => PHASES.has(data.phase) && PHASES.get(data.phase)[0] === data.seq
const stamp = (status, now, watch) => ({
  bridge: 'whisper.v2', status, observed_at: new Date(now).toISOString(), watch
})

export function popupState(item) {
  if (item == null) return { etape: 'Hermes', message: 'En attente de notification', pct: null }
  if (item.source !== 'hermes') throw new Error('Source inattendue')
  if (nativeEvent(item)) {
    const { task_id, phase, seq } = item.data
    if (!validTask(task_id) || !validPhase(item.data)) return unavailable('Événement non reconnu')
    const [, message, emoji] = PHASES.get(phase)
    return { etape: 'Hermes · ' + task_id.slice(0, 8), message, emoji, phase, seq, pct: null, maj: item.created_at }
  }
  const { pct, etapes_faites: done, etapes_total: total } = item.data ?? {}
  const state = {
    etape: line(item.title, 120) || 'Hermes',
    message: line(item.body, 160),
    emoji: ({ success: '✓', critical: '!', warning: '⚠' })[item.level] || '✦',
    pct: Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null,
    maj: item.created_at
  }
  if (Number.isSafeInteger(total) && Number.isSafeInteger(done) && total > 0 && done >= 0 && done <= total) {
    state.etapes_faites = done
    state.etapes_total = total
  }
  return state
}

// L'API renvoie les arrivées dans l'ordre décroissant. La séquence ne
// s'applique qu'au sein d'une tâche. Un rejeu ne rajeunit pas son événement.
export function selectPopupState(items, { now = Date.now(), taskId, watch = false } = {}) {
  if (taskId !== undefined && !validTask(taskId)) throw new Error('taskId invalide')
  const tasks = new Map()
  let legacy
  for (const [index, item] of items.entries()) {
    if (item?.source !== 'hermes') throw new Error('Source inattendue')
    if (!nativeEvent(item)) {
      if (taskId === undefined && !legacy) legacy = { item, index }
      continue
    }
    const data = item.data
    const id = validTask(data.task_id) ? data.task_id.toLowerCase() : null
    if (taskId !== undefined && id !== taskId.toLowerCase()) continue
    const prior = tasks.get(id)
    if (prior?.invalid) continue
    if (!id || !validPhase(data) || (prior?.item.data.seq === data.seq && prior.item.data.phase !== data.phase)) {
      tasks.set(id, { index: prior?.index ?? index, invalid: true })
    } else if (!prior || data.seq >= prior.item.data.seq) {
      tasks.set(id, { item, index })
    }
  }
  const selected = [...tasks.values()].reduce((best, row) => !best || row.index < best.index ? row : best, legacy)
  const unknown = message => ({ ...unavailable(message), ...stamp('unknown', now, watch) })
  if (!selected) return unknown('En attente de notification')
  if (selected.invalid) return unknown('Événement non reconnu')
  const item = selected.item
  const timestamp = typeof item.created_at === 'string' ? Date.parse(item.created_at) : NaN
  if (!Number.isFinite(timestamp) || timestamp > now) return unknown('Horodatage non confirmé')
  if (now - timestamp >= 120000) {
    return { ...unavailable('État périmé'), ...stamp('stale', now, watch), maj: item.created_at }
  }
  return { ...popupState(item), ...stamp('fresh', now, watch) }
}

async function publish(dir, state) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'WHISPER_HERMES.json')
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

export async function syncPopup({ port, token, dir, taskId, watch = false }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port local invalide')
  if (!parseApiKey(token)) throw new Error('WHISPER_POPUP_KEY requise (clé API du flux Hermes)')
  if (taskId !== undefined && !validTask(taskId)) throw new Error('taskId invalide')
  let state
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/notifications?source=hermes&limit=100`, {
      headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(4000)
    })
    if (!response.ok) throw new Error(`Lecture locale refusée (HTTP ${response.status})`)
    const { items } = await response.json()
    if (!Array.isArray(items)) throw new Error('Réponse inattendue')
    state = selectPopupState(items, { taskId, watch })
  } catch (error) {
    await publish(dir, { ...unavailable('Lecture interrompue'), ...stamp('unknown', Date.now(), false) })
    throw error
  }
  await publish(dir, state)
}

if (import.meta.main) {
  try {
    const { positionals, values } = parseArgs({
      options: { watch: { type: 'boolean', default: false }, 'task-id': { type: 'string' } },
      allowPositionals: true
    })
    if (positionals.length !== 1) throw new Error('Usage : node bridge.mjs DOSSIER [--watch] [--task-id HEX32]')
    const [dir] = positionals
    const { watch } = values
    const stop = new AbortController()
    if (watch) {
      process.once('SIGINT', () => stop.abort())
      process.once('SIGTERM', () => stop.abort())
    }
    do {
      await syncPopup({ dir, port: Number(process.env.WHISPER_PORT ?? 8788), token: process.env.WHISPER_POPUP_KEY,
        taskId: values['task-id'], watch })
      if (watch) await sleep(6000, undefined, { signal: stop.signal }).catch(error => {
        if (!stop.signal.aborted) throw error
      })
    } while (watch && !stop.signal.aborted)
    if (stop.signal.aborted) await publish(dir, { ...unavailable('Pont arrêté'), ...stamp('stopped', Date.now(), false) })
  } catch (error) {
    console.error('Pont Hermes interrompu.', error.message)
    process.exitCode = 1
  }
}
