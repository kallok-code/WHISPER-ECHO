import { randomInt } from 'node:crypto'
import { AppError } from './errors.mjs'
import { safeEqualString } from './security.mjs'

// Un seul code temporaire, valable sur le serveur local qui l'a généré.
export function createPairing(issue, now = Date.now) {
  let code = null, deadline = 0, remaining = 0
  function renew() {
    const old = code
    do { code = String(randomInt(100000000)).padStart(8,'0') } while (old === code)
    deadline = now() + 120000
    remaining = 5
    return code
  }
  function redeem(input) {
    if (!code || remaining <= 0 || now() >= deadline) {
      throw new AppError(410, 'pair_expired', 'Demandez un nouveau code dans la fenêtre du pilote.')
    }
    remaining--
    if (typeof input !== 'string' || !/^\d{8}$/.test(input) || !safeEqualString(input,code)) {
      throw new AppError(401, 'pair_invalid', 'Code incorrect')
    }
    code = null
    return {token:issue()}
  }
  return {renew, redeem}
}
