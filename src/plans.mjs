import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
export const PLANS_FILE = join(HERE, '..', 'config', 'plans.json')
export const ALL_SCOPES = ['notify:write', 'notify:read', 'stream', 'chat', 'webhooks:write']

export function loadPlans(file = PLANS_FILE) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || !parsed.plans || typeof parsed.plans !== 'object') {
    throw new Error('plans.json invalide : objet "plans" attendu')
  }
  for (const [id, plan] of Object.entries(parsed.plans)) {
    for (const field of ['quota_month', 'rate_per_minute', 'retention_days', 'max_tags']) {
      if (!Number.isInteger(plan[field]) || plan[field] <= 0) {
        throw new Error(`plan ${id} : ${field} doit être un entier positif`)
      }
    }
    if (!plan.features || typeof plan.features !== 'object') {
      throw new Error(`plan ${id} : features attendues`)
    }
  }
  return parsed
}

export function planOf(plans, id) {
  const plan = plans.plans[id]
  if (!plan) throw new Error(`plan inconnu : ${id}`)
  return { id, ...plan }
}

export function publicCatalog(plans) {
  return {
    schema: plans.schema,
    market: plans.market,
    plans: Object.entries(plans.plans).map(([id, p]) => ({
      id,
      ...p,
      scopes: ALL_SCOPES
    }))
  }
}

export function defaultScopesForPlan(_planId) {
  return [...ALL_SCOPES]
}
