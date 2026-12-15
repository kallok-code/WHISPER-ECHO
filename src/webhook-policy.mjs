import { lookup as resolveHost } from 'node:dns/promises'
import { request as sendHttps } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { ValidationError } from './errors.mjs'

// Par prudence on exclut les blocs spéciaux entiers, y compris leurs exceptions.
const special = new BlockList()
for (const cidr of [
  '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.31.196.0/24','192.52.193.0/24',
  '192.88.99.0/24','192.168.0.0/16','192.175.48.0/24','198.18.0.0/15',
  '198.51.100.0/24','203.0.113.0/24','224.0.0.0/4','240.0.0.0/4',
  '2001::/23','2001:db8::/32','2002::/16','3fff::/20','2620:4f:8000::/48'
]) {
  const [address, bits] = cidr.split('/')
  special.addSubnet(address, Number(bits), isIP(address) === 6 ? 'ipv6' : 'ipv4')
}
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')

function isPublic(row) {
  if (!row || typeof row.address !== 'string' || row.address.includes('%')) return false
  const { address, family } = row
  if (isIP(address) !== family) return false
  if (family === 4) return !special.check(address, 'ipv4')
  return family === 6 && global6.check(address, 'ipv6') && !special.check(address, 'ipv6')
}

function denied() {
  return new ValidationError([{field:'url', issue:'Destination HTTPS non autorisée'}])
}

function target(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[?#@\s\\]/.test(value)) throw denied()
  let url
  try { url = new URL(value) } catch { throw denied() }
  const host = url.hostname
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !host.includes('.') || isIP(host) || !host.split('.').every(label =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
      /(?:^|\.)(localhost|local|internal|home|lan|arpa|onion)$/.test(host)) throw denied()
  return url
}

export function validateTargets(values) {
  if (!Array.isArray(values) || values.length > 128) throw denied()
  return values.map(item => target(item).href)
}

export function configuredTargets(raw) {
  if (raw === undefined) return []
  try { return validateTargets(JSON.parse(raw)) }
  catch { throw new Error('WHISPER_WEBHOOK_TARGETS doit contenir un tableau JSON de destinations HTTPS autorisées') }
}

// La résolution système ne prend pas AbortSignal. Un résultat tardif ne déclenche jamais d’envoi.
async function resolveWithin(lookup, host, signal) {
  signal.throwIfAborted()
  let cancel
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, {once:true})
  })
  try { return await Promise.race([lookup(host, { all:true, verbatim:true }), aborted]) }
  finally { signal.removeEventListener('abort', cancel) }
}

export function createWebhookPolicy({
  webhookTargets = [], lookup = resolveHost, request = sendHttps, allowLoopbackForTests = false
} = {}) {
  const allowed = new Set(validateTargets(webhookTargets))
  function assertAllowed(value) {
    // Récepteurs HTTP éphémères uniquement dans le banc de tests. Aucune option CLI.
    if (allowLoopbackForTests === true && /^http:\/\/127\.0\.0\.1:\d{1,5}\/(?:receive|hook)$/.test(value)) {
      const local = new URL(value)
      if (Number(local.port) >= 1024) return local
    }
    const url = target(value)
    if (!allowed.has(url.href)) throw denied()
    return url
  }
  async function post(value, { headers, body, signal = AbortSignal.timeout(4000), stillAllowed = () => true }) {
    const url = assertAllowed(value)
    if (url.protocol === 'http:') {
      if (!stillAllowed()) throw denied()
      return fetch(url, { method:'POST', redirect:'error', headers, body, signal })
    }
    const records = await resolveWithin(lookup, url.hostname, signal)
    if (!Array.isArray(records) || !records.length || !records.every(isPublic)) throw denied()
    signal.throwIfAborted()
    if (!stillAllowed()) throw denied()
    // Connexion numérique sans deuxième DNS. SNI et vérification du certificat au nom autorisé.
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: records[0].address, servername: url.hostname, port: 443,
        rejectUnauthorized: true, agent: false, signal, method:'POST', path:url.pathname,
        headers:{ ...headers, host:url.hostname }
      }, response => {
        resolve({status:response.statusCode})
        response.destroy()
      })
      req.once('error', reject)
      req.end(body)
    })
  }
  return { assertAllowed, post }
}
