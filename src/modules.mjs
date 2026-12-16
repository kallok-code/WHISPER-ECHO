import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { SOURCE_RE } from './validate.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const MODULES_ROOT = resolve(HERE, '..', 'modules')

export class ModuleError extends Error {
  constructor(message) { super(message); this.name = 'ModuleError'; this.code = 'module_error' }
}

export function createModules(root = MODULES_ROOT) {
  let registry = null
  const cache = new Map()

  function readRegistry() {
    if (registry) return registry
    const file = join(root, 'registry.json')
    if (!existsSync(file)) throw new ModuleError(`registre absent : ${file}`)
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed?.schema !== 'forge-awen.modules.v1' || !Array.isArray(parsed.modules)) {
      throw new ModuleError('registry.json : schéma forge-awen.modules.v1 attendu')
    }
    // /ready, le routage et OpenAPI partagent le registre. On importe le code au premier appel.
    const ids = new Set()
    const names = new Set()
    registry = parsed.modules.map(entry => {
      if (typeof entry?.id !== 'string' || !entry.id.trim()) throw new ModuleError('entrée de registre sans id')
      if (ids.has(entry.id)) throw new ModuleError(`id dupliqué : ${entry.id}`)
      ids.add(entry.id)
      const descriptor = manifest(entry)
      const { name, kind } = descriptor.meta
      if (names.has(name)) throw new ModuleError(`nom dupliqué : ${name}`)
      if (kind === 'adapter' && !SOURCE_RE.test(name)) throw new ModuleError(`nom d’adaptateur invalide : ${name}`)
      names.add(name)
      return descriptor
    })
    return registry
  }

  function manifest(entry) {
    if (typeof entry?.path !== 'string' || !entry.path.trim()) throw new ModuleError('entrée de registre sans path')
    const dir = resolve(root, entry.path)
    const rel = relative(root, dir)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new ModuleError(`chemin de module hors racine : ${entry.path}`)
    const mf = join(dir, 'module.json')
    if (!existsSync(mf)) throw new ModuleError(`module.json absent : ${entry.path}`)
    const meta = JSON.parse(readFileSync(mf, 'utf8'))
    for (const field of ['name', 'version', 'kind', 'entry']) {
      if (typeof meta?.[field] !== 'string' || !meta[field].trim()) throw new ModuleError(`module.json ${entry.path} : ${field} requis`)
    }
    if (meta.capabilities !== undefined &&
        (!Array.isArray(meta.capabilities) || meta.capabilities.some(c => typeof c !== 'string' || !c.trim()))) {
      throw new ModuleError(`module.json ${entry.path} : capabilities doit être une liste de chaînes`)
    }
    const entryFile = resolve(dir, meta.entry)
    const relEntry = relative(dir, entryFile)
    if (relEntry.startsWith('..') || isAbsolute(relEntry)) throw new ModuleError(`entrée hors module : ${entry.path}`)
    if (!existsSync(entryFile)) throw new ModuleError(`entrée absente : ${entry.path}/${meta.entry}`)
    if (entry.name && entry.name !== meta.name) throw new ModuleError(`registre ${entry.name} ≠ module.json ${meta.name}`)
    if (!['adapter', 'chatbot', 'surface'].includes(meta.kind)) throw new ModuleError(`kind inconnu : ${meta.kind}`)
    return { meta, dir, entryFile, path: entry.path }
  }

  function list() {
    return readRegistry().map(({ meta, path }) => ({
      name: meta.name,
      version: meta.version,
      kind: meta.kind,
      description: meta.description || '',
      capabilities: [...(meta.capabilities ?? [])],
      path
    }))
  }

  async function load(m) {
    if (cache.has(m.entryFile)) return cache.get(m.entryFile)
    const mod = await import(pathToFileURL(m.entryFile).href)
    const record = { ...m, module: mod }
    cache.set(m.entryFile, record)
    return record
  }

  async function adapter(name) {
    if (typeof name !== 'string' || !SOURCE_RE.test(name)) throw new ModuleError('nom d’adaptateur invalide')
    const entry = readRegistry().find(e => e.meta.kind === 'adapter' && e.meta.name === name)
    if (!entry) throw new ModuleError(`adaptateur inconnu : ${name}`)
    const record = await load(entry)
    if (record.meta.kind !== 'adapter' || typeof record.module.normalize !== 'function') {
      throw new ModuleError(`module ${name} n’expose pas normalize()`)
    }
    return record
  }

  async function chatbot() {
    const entry = readRegistry().find(e => e.meta.kind === 'chatbot')
    if (!entry) throw new ModuleError('module chatbot absent')
    const record = await load(entry)
    if (record.meta.kind !== 'chatbot' || typeof record.module.handleMessage !== 'function') {
      throw new ModuleError('module chatbot n’expose pas handleMessage()')
    }
    return record
  }

  return { root, list, adapter, chatbot, manifest }
}

export function validateRegistry(root = MODULES_ROOT) {
  const modules = createModules(root)
  return modules.list()
}
