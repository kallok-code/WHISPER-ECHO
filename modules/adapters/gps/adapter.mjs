import { bad, cleanLevel, cleanLink, cleanTags, clip, isObject } from '../_shared.mjs'

const EVENTS = ['position', 'arrival', 'departure', 'geofence', 'sos']
const EVENT_LABEL = {
  position: 'Position', arrival: 'Arrivée', departure: 'Départ', geofence: 'Zone', sos: 'SOS'
}

function num(value, field, { min = -Infinity, max = Infinity, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw bad(field, 'nombre requis')
    return null
  }
  const n = Number(value)
  if (!Number.isFinite(n)) throw bad(field, 'nombre attendu')
  if (n < min || n > max) throw bad(field, `intervalle ${min}..${max}`)
  return n
}

export function normalize(payload) {
  if (!isObject(payload)) throw bad('body', 'objet JSON attendu')
  const lat = num(payload.lat ?? payload.latitude, 'lat', { min: -90, max: 90, required: true })
  const lon = num(payload.lon ?? payload.lng ?? payload.longitude, 'lon', { min: -180, max: 180, required: true })
  const accuracy = num(payload.accuracy_m ?? payload.accuracy, 'accuracy_m', { min: 0, max: 100000 })
  const event = payload.event === undefined ? 'position' : String(payload.event)
  if (!EVENTS.includes(event)) throw bad('event', `valeurs: ${EVENTS.join(', ')}`)
  const label = typeof payload.label === 'string' ? clip(payload.label.trim(), 80) : ''
  const title = clip(`GPS · ${label || EVENT_LABEL[event]}`.trim(), 120)
  const body = `${lat.toFixed(5)}, ${lon.toFixed(5)}` + (accuracy !== null ? ` · ±${Math.round(accuracy)} m` : '') +
    (label ? `\n${label}` : '')
  const data = {
    lat, lon, accuracy_m: accuracy, event, label: label || null,
    speed_kmh: num(payload.speed_kmh, 'speed_kmh', { min: 0, max: 2000 }),
    heading: num(payload.heading, 'heading', { min: 0, max: 360 }),
    source_timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : null
  }
  const level = cleanLevel(payload.level ?? (event === 'sos' ? 'critical' : event === 'geofence' ? 'warning' : 'info'))
  return {
    source: 'gps',
    title,
    body,
    level,
    priority: Number.isInteger(payload.priority) ? payload.priority : (event === 'sos' ? 9 : 5),
    deep_link: cleanLink(payload.deep_link ?? payload.url),
    tags: cleanTags(payload.tags ?? ['gps', event]),
    data
  }
}
