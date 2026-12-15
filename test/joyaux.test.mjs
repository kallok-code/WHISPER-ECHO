import test from 'node:test'
import assert from 'node:assert/strict'
import { JOYAUX, xpDeLEtat, palierDe, resumeXp } from '../modules/joyaux-awen-primal/joyaux.mjs'

test('JOYAUX AWEN PRIMAL — 9 paliers, seuils strictement croissants, départ à 0', () => {
  assert.equal(JOYAUX.length, 9)
  assert.equal(JOYAUX[0].xp, 0)
  assert.equal(JOYAUX[0].nom, 'Éclat')
  for (let i = 1; i < JOYAUX.length; i++) {
    assert.ok(JOYAUX[i].xp > JOYAUX[i - 1].xp, `palier ${i} non croissant`)
    assert.equal(JOYAUX[i].niveau, JOYAUX[i - 1].niveau + 1)
  }
  assert.equal(JOYAUX.at(-1).nom, 'Joyau AWEN PRIMAL')
})

test('xpDeLEtat — xp explicite prioritaire, sinon 10/pt + 15/étape, borné', () => {
  assert.equal(xpDeLEtat({ xp: 321 }), 321)
  assert.equal(xpDeLEtat({ pct: 50 }), 500)
  assert.equal(xpDeLEtat({ pct: 10, etapes_faites: 2 }), 130)
  assert.equal(xpDeLEtat({ pct: 999 }), 1000)
  assert.equal(xpDeLEtat({ pct: -5 }), 0)
  assert.equal(xpDeLEtat({}), 0)
})

test('palierDe — bornes exactes et % dans le palier', () => {
  assert.equal(palierDe(0).joyau, 'Éclat')
  assert.equal(palierDe(99).niveau, 1)
  assert.equal(palierDe(100).joyau, 'Étincelle')
  assert.equal(palierDe(250).joyau, 'Cristal')
  assert.equal(palierDe(450).joyau, 'Émeraude')
  assert.equal(palierDe(700).joyau, 'Saphir')
  assert.equal(palierDe(1000).joyau, 'Rubis')
  assert.equal(palierDe(1400).joyau, 'Diamant')
  assert.equal(palierDe(2000).joyau, 'Couronne')
  assert.equal(palierDe(3000).joyau, 'Joyau AWEN PRIMAL')
  assert.equal(palierDe(3000).suivant, null)
  assert.equal(palierDe(3000).pct_palier, 100)
  const p = palierDe(350)
  assert.equal(p.niveau, 3)
  assert.equal(p.xp_suivant, 450)
  assert.equal(p.pct_palier, 50)
})

test('resumeXp — texte court prêt pour le popup', () => {
  const r = resumeXp({ pct: 35, etapes_faites: 0 })
  assert.equal(r.texte, 'Niv.3 💎 Cristal · 350/450 XP')
  assert.equal(resumeXp({ xp: 3000 }).texte, 'Niv.9 🌟 Joyau AWEN PRIMAL · 3000 XP')
  assert.match(resumeXp({ xp: 10 }).texte, /^Niv\.1 ✦ Éclat · 10\/100 XP$/)
})
