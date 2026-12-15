import { isIP, SocketAddress } from 'node:net'
import { AppError } from './errors.mjs'

// Les requêtes arrivant par le même mandataire partagent son compteur TCP.
// Aucun en-tête, secret ou corps de requête n'entre dans la clé.
function peerAddress(req) {
  const address = req?.socket?.remoteAddress
  if (typeof address !== 'string' || address.length > 64) return 'unknown'
  const family = isIP(address)
  if (family === 4) return address
  if (family !== 6) return 'unknown'
  const ip = new SocketAddress({ family: 'ipv6', address }).address
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip
}

/**
 * Créer une fois par serveur et appeler avant l'authentification du webhook.
 * Fenêtres fixes alignées sur l'époque Unix. now() renvoie une Date ou des ms.
 * Chaque appel admis consomme une place, même si l'authentification échoue ensuite.
 * Compteurs en mémoire, locaux à cette instance, sans minuterie.
 */
export function createTelegramLimiter(options = {}) {
  const { perAddress = 120, globalLimit = 600, maxBuckets = 256, windowMs = 60000, now = Date.now } = options
  for (const [key, value] of Object.entries({ perAddress, globalLimit, maxBuckets, windowMs })) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(key + ' doit être un entier positif sûr')
  }
  if (typeof now !== 'function') throw new TypeError('now doit être une fonction')

  const counts = new Map()
  let lastTime = 0
  let windowId = 0
  let total = 0

  function reject(scope, limit) {
    const retry = Math.ceil((windowMs - lastTime % windowMs) / 1000)
    throw new AppError(429, 'rate_limited', 'Limite de débit Telegram atteinte',
      { scope, limit, window_s: windowMs / 1000, retry_after: retry },
      { 'retry-after': String(retry) })
  }

  return function checkTelegram(req) {
    const reading = now()
    const time = reading instanceof Date ? reading.getTime() : reading
    if (!Number.isSafeInteger(time) || time < 0) throw new RangeError('Horloge Telegram invalide')
    // Un recul de l'horloge ne doit pas rouvrir une fenêtre déjà consommée.
    lastTime = Math.max(lastTime, time)
    const current = Math.floor(lastTime / windowMs)
    if (current !== windowId) {
      windowId = current
      total = 0
      counts.clear()
    }
    if (total >= globalLimit) reject('instance', globalLimit)
    const peer = peerAddress(req)
    const used = counts.get(peer) ?? 0
    if (used >= perAddress) reject('address', perAddress)
    // Ne jamais évincer un compteur actif pour accueillir une nouvelle adresse.
    if (!used && counts.size >= maxBuckets) reject('buckets', maxBuckets)
    counts.set(peer, used + 1)
    total++
  }
}
