import { bad, cleanData, cleanLevel, cleanLink, cleanTags, clip, firstString, isObject } from '../_shared.mjs'

export function normalize(payload) {
  if (!isObject(payload)) throw bad('body', 'objet JSON attendu')
  const title = clip(firstString(payload.title, payload.subject) || 'Hermes', 120)
  const body = clip(firstString(payload.message, payload.body, payload.text, payload.content, payload.summary), 4000)
  if (!body && !payload.title && !payload.subject) throw bad('body', 'message ou titre requis')
  const data = cleanData(payload.data ?? payload.metadata ?? {})
  if (payload.run_id || payload.session_id) {
    data.hermes = { run_id: payload.run_id ?? null, session_id: payload.session_id ?? null }
  }
  return {
    source: 'hermes',
    title,
    body,
    level: cleanLevel(payload.level),
    priority: Number.isInteger(payload.priority) ? payload.priority : 5,
    deep_link: cleanLink(payload.deep_link ?? payload.url),
    tags: cleanTags(payload.tags),
    data
  }
}
