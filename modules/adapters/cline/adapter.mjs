import { bad, cleanData, cleanLevel, cleanLink, cleanTags, clip, firstString, isObject } from '../_shared.mjs'

const LEVEL_HINTS = {
  error: 'critical', failed: 'critical', failure: 'critical',
  warn: 'warning', completed: 'success', done: 'success', success: 'success',
  info: 'info', running: 'info'
}

export function normalize(payload) {
  if (!isObject(payload)) throw bad('body', 'objet JSON attendu')
  const kind = typeof payload.type === 'string' ? payload.type.toLowerCase() : ''
  const title = clip(firstString(payload.title) || (kind ? `Cline · ${kind}` : 'Cline'), 120)
  const body = clip(firstString(payload.message, payload.task, payload.content, payload.text, payload.result), 4000)
  if (!body && !payload.title) throw bad('body', 'message, task ou titre requis')
  const level = cleanLevel(payload.level ?? LEVEL_HINTS[kind] ?? 'info')
  const data = cleanData(payload.data ?? payload.metadata ?? {})
  const extras = {}
  for (const key of ['task_id', 'taskId', 'tool', 'status', 'path']) {
    if (payload[key] !== undefined) extras[key] = payload[key]
  }
  if (Object.keys(extras).length) data.cline = extras
  return {
    source: 'cline',
    title,
    body,
    level,
    priority: Number.isInteger(payload.priority) ? payload.priority : (level === 'critical' ? 8 : 5),
    deep_link: cleanLink(payload.deep_link ?? payload.url),
    tags: cleanTags(payload.tags ?? (kind ? [kind] : undefined)),
    data
  }
}
