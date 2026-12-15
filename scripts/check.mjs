#!/usr/bin/env node
/* Vérification statique du dépôt : syntaxe, JSON, registre FORGE AWEN, fichiers requis. */
import { spawnSync } from 'node:child_process'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateRegistry } from '../src/modules.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const notes = []

function walk(dir, suffix) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full, suffix))
    else if (full.endsWith(suffix)) out.push(full)
  }
  return out
}

for (const file of [...walk(join(ROOT, 'src'), '.mjs'), ...walk(join(ROOT, 'modules'), '.mjs'), ...walk(join(ROOT, 'scripts'), '.mjs'), ...walk(join(ROOT, 'test'), '.mjs')]) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) failures.push(`syntaxe ${file}: ${result.stderr.split('\n')[0]}`)
}
notes.push(`syntaxe: ${walk(join(ROOT, 'src'), '.mjs').length + walk(join(ROOT, 'modules'), '.mjs').length} fichiers`)

for (const jsonFile of ['package.json', 'config/plans.json', 'modules/registry.json', ...walk(join(ROOT, 'modules'), 'module.json')]) {
  const path = jsonFile.includes(':') || jsonFile.startsWith('/') || jsonFile.startsWith('\\') ? jsonFile : join(ROOT, jsonFile)
  try { JSON.parse(readFileSync(path, 'utf8')) } catch (error) { failures.push(`JSON ${jsonFile}: ${error.message}`) }
}

try {
  const modules = validateRegistry(join(ROOT, 'modules'))
  if (modules.length !== 5) failures.push(`registre: 5 modules attendus, ${modules.length} trouvés`)
  notes.push(`modules: ${modules.map(m => `${m.name}@${m.version}`).join(', ')}`)
} catch (error) { failures.push(`registre: ${error.message}`) }

for (const required of ['public/index.html', 'public/whisper.css', 'public/whisper.js', 'README.md', 'docs/API.md', 'docs/ASSIMILATION_TELEGRAM.md']) {
  if (!existsSync(join(ROOT, required))) failures.push(`fichier requis absent: ${required}`)
}

// Interdits simples : aucune clé admin en dur, aucun secret dans le dépôt.
for (const file of [...walk(join(ROOT, 'src'), '.mjs'), ...walk(join(ROOT, 'modules'), '.mjs'), ...walk(join(ROOT, 'public'), '.js')]) {
  const content = readFileSync(file, 'utf8')
  if (/wadm_[A-Za-z0-9_-]{20,}/.test(content) || /whsec_[A-Za-z0-9_-]{20,}/.test(content) || /\bsk-[A-Za-z0-9]{20,}/.test(content)) {
    failures.push(`secret potentiel en dur: ${file}`)
  }
}

if (failures.length) {
  console.error(JSON.stringify({ status: 'FAIL', failures, notes }, null, 2))
  process.exit(1)
}
console.log(JSON.stringify({ status: 'PASS', notes }, null, 2))
