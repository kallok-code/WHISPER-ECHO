export const LEVELS = ['info', 'success', 'warning', 'critical']

export function bad(field, issue) {
  const err = new Error(issue)
  err.name = 'AdapterError'
  err.status = 422
  err.code = 'validation_error'
  err.field = field
  return err
}

export function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

export function clip(value, max) {
  return String(value).slice(0, max)
}

export function cleanLevel(value, fallback = 'info') {
  if (value === undefined || value === null || value === '') return fallback
  const level = String(value)
  if (!LEVELS.includes(level)) throw bad('level', `niveaux: ${LEVELS.join(', ')}`)
  return level
}

export function cleanTags(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw bad('tags', 'tableau de chaînes attendu')
  return [...new Set(value.filter(v => typeof v === 'string' && v.trim()).map(v => clip(v.trim(), 32)))].slice(0, 20)
}

export function cleanLink(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null
  } catch { return null }
}

export function cleanData(value) {
  if (!isObject(value)) return {}
  try {
    const raw = JSON.stringify(value)
    if (Buffer.byteLength(raw, 'utf8') > 16 * 1024) return {}
    return JSON.parse(raw)
  } catch { return {} }
}
