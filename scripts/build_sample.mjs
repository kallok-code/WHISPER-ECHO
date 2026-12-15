#!/usr/bin/env node
/* Construit l'échantillon autonome samples/whisper-design-sample.html à partir de public/.
   Un seul fichier, aucune dépendance : ouvre-le pour valider le design. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const publicDir = join(ROOT, 'public')
const outDir = join(ROOT, 'samples')
mkdirSync(outDir, { recursive: true })

const html = readFileSync(join(publicDir, 'index.html'), 'utf8')
const css = readFileSync(join(publicDir, 'whisper.css'), 'utf8')
const js = readFileSync(join(publicDir, 'whisper.js'), 'utf8')

let out = html
  .replace(/^\s*<link rel="stylesheet" href="\/whisper\.css">\s*$/m, `  <style>\n${css}\n  </style>`)
  .replace(/^\s*<link rel="icon" href="\/favicon\.svg"[^>]*>\s*$/m, '')
  .replace(/^\s*<link rel="manifest" href="\/manifest\.webmanifest">\s*$/m, '')
  .replace(/^\s*<script src="\/whisper\.js" type="module"><\/script>\s*$/m,
    `  <script>window.__WHISPER_SAMPLE__ = {};</script>\n  <script type="module">\n${js}\n  </script>`)

if (!out.includes('__WHISPER_SAMPLE__') || out.includes('src="/whisper.js"')) {
  throw new Error('build_sample : marqueurs HTML introuvables — mise à jour requise')
}
const file = join(outDir, 'whisper-design-sample.html')
writeFileSync(file, out, 'utf8')
console.log(JSON.stringify({ file, bytes: Buffer.byteLength(out), states: ['idle', 'flash', 'beacon', 'open', 'chat'] }))
