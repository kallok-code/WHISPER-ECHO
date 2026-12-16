import test from 'node:test'
import assert from 'node:assert/strict'
import { ECHELLES, JOYAUX, xpDeLEtat, xpDeNiveau, niveauDe, echelleDe, palierDe, resumeXp } from '../modules/joyaux-awen-primal/joyaux.mjs'

test('ÉCHELLES — 4 échelles continues de LV 1 à ∞ (ÉCHO 1–10, PRIMAL 11–25, AWEN 26–50, TITANE-INFINITY 51+)', () => {
  assert.deepEqual(ECHELLES.map(e => [e.nom, e.de, e.a]), [
    ['ÉCHO', 1, 10], ['PRIMAL', 11, 25], ['AWEN', 26, 50], ['TITANE-INFINITY', 51, null]
  ])
  assert.equal(echelleDe(1).nom, 'ÉCHO')
  assert.equal(echelleDe(10).nom, 'ÉCHO')
  assert.equal(echelleDe(11).nom, 'PRIMAL')
  assert.equal(echelleDe(25).nom, 'PRIMAL')
  assert.equal(echelleDe(26).nom, 'AWEN')
  assert.equal(echelleDe(50).nom, 'AWEN')
  assert.equal(echelleDe(51).nom, 'TITANE-INFINITY')
  assert.equal(echelleDe(9999).nom, 'TITANE-INFINITY')
})

test('xpDeNiveau — bornes exactes et stricte croissance sur 1..200', () => {
  assert.equal(xpDeNiveau(1), 0)
  assert.equal(xpDeNiveau(10), 720)
  assert.equal(xpDeNiveau(11), 800)
  assert.equal(xpDeNiveau(14), 1100)
  assert.equal(xpDeNiveau(25), 2200)
  assert.equal(xpDeNiveau(26), 2300)
  assert.equal(xpDeNiveau(50), 7100)
  assert.equal(xpDeNiveau(51), 7300)
  assert.equal(xpDeNiveau(52), 7700)
  for (let n = 1; n < 200; n++) assert.ok(xpDeNiveau(n + 1) > xpDeNiveau(n), `niveau ${n}`)
})

test('niveauDe — tout XP appartient au niveau dont le seuil est le plus haut atteint', () => {
  for (const [xp, n] of [[0, 1], [79, 1], [80, 2], [719, 9], [720, 10], [799, 10], [800, 11],
    [1165, 14], [1199, 14], [1200, 15], [2200, 25], [2299, 25], [2300, 26], [7100, 50], [7299, 50], [7300, 51]]) {
    assert.equal(niveauDe(xp), n, `xp ${xp}`)
  }
  assert.ok(niveauDe(10_000_000) > 25000)
})

test('palierDe — joyaux historiques 1–9 conservés, puis joyau de l’échelle', () => {
  assert.equal(JOYAUX.length, 9)
  assert.equal(palierDe(0).joyau, 'Éclat')
  assert.equal(palierDe(400).niveau, 6)
  assert.equal(palierDe(400).joyau, 'Rubis')
  assert.equal(palierDe(400).echelle, 'ÉCHO')
  const p10 = palierDe(720)
  assert.equal(p10.niveau, 10)
  assert.equal(p10.joyau, 'Écho')
  assert.equal(p10.echelle, 'ÉCHO')
  const p14 = palierDe(1165)
  assert.equal(p14.niveau, 14)
  assert.equal(p14.echelle, 'PRIMAL')
  assert.equal(p14.echelle_titre, 'Maîtrise du vivant')
  assert.equal(p14.joyau, 'Primal')
  assert.equal(p14.xp_palier, 1100)
  assert.equal(p14.xp_suivant, 1200)
  assert.equal(p14.suivant, 'Primal')
  assert.equal(p14.pct_palier, 65)
  assert.equal(palierDe(7300).echelle, 'TITANE-INFINITY')
  assert.equal(palierDe(7300).niveau, 51)
})

test('xpDeLEtat — xp explicite prioritaire, sinon 10/pt + 15/étape, borné', () => {
  assert.equal(xpDeLEtat({ xp: 321 }), 321)
  assert.equal(xpDeLEtat({ pct: 50 }), 500)
  assert.equal(xpDeLEtat({ pct: 10, etapes_faites: 2 }), 130)
  assert.equal(xpDeLEtat({ pct: 999 }), 1000)
  assert.equal(xpDeLEtat({ pct: -5 }), 0)
  assert.equal(xpDeLEtat({}), 0)
})

test('resumeXp — texte court prêt pour le popup, échelle incluse', () => {
  assert.equal(resumeXp({ pct: 35, etapes_faites: 0 }).texte, 'Niv.5 🔷 Saphir · ÉCHO · 350/400 XP')
  assert.equal(resumeXp({ xp: 1165 }).texte, 'Niv.14 🦋 Primal · PRIMAL · 1165/1200 XP')
  assert.match(resumeXp({ xp: 10 }).texte, /^Niv\.1 ✦ Éclat · ÉCHO · 10\/80 XP$/)
  assert.match(resumeXp({ xp: 7300 }).texte, /^Niv\.51 ♾️ Titane · TITANE-INFINITY · 7300\/7700 XP$/)
})
