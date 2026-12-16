/* JOYAUX AWEN PRIMAL — échelles et paliers-joyaux de la progression XP du popup WHISPER-ECHO.
 * Pur, sans dépendance, déterministe : mêmes entrées → même sortie.
 * Aucun délai, aucune date : on ne mesure que l'XP acquis.
 *
 * ÉCHELLES (Kevin, 2026-12-15) :
 *   ÉCHO            LV   1 à  10  — Formation ÉCHO SYNC
 *   PRIMAL          LV  11 à  25  — Maîtrise du vivant
 *   AWEN            LV  26 à  50  — Pleine conscience, kundalini, spiritualité
 *   TITANE-INFINITY LV  51 à  ∞   — Maîtrise et compréhension du temps et de la chronologie
 *
 * Table XP→niveau (pas constant par échelle, aucune borne haute) :
 *   ÉCHO            départ    0, pas  80  (LV 1 = 0   … LV 10 = 720)
 *   PRIMAL          départ  800, pas 100  (LV 11 = 800  … LV 25 = 2200)
 *   AWEN            départ 2300, pas 200  (LV 26 = 2300 … LV 50 = 7100)
 *   TITANE-INFINITY départ 7300, pas 400  (LV 51 = 7300 … sans fin)
 */

export const ECHELLES = Object.freeze([
  { id: 'ECHO', nom: 'ÉCHO', de: 1, a: 10, xp_depart: 0, pas: 80, joyau: 'Écho', emoji: '🌊', titre: 'Formation ÉCHO SYNC' },
  { id: 'PRIMAL', nom: 'PRIMAL', de: 11, a: 25, xp_depart: 800, pas: 100, joyau: 'Primal', emoji: '🦋', titre: 'Maîtrise du vivant' },
  { id: 'AWEN', nom: 'AWEN', de: 26, a: 50, xp_depart: 2300, pas: 200, joyau: 'Awen', emoji: '✨', titre: 'Pleine conscience — kundalini, spiritualité' },
  { id: 'TITANE_INFINITY', nom: 'TITANE-INFINITY', de: 51, a: null, xp_depart: 7300, pas: 400, joyau: 'Titane', emoji: '♾️', titre: 'Maîtrise et compréhension du temps et de la chronologie' }
])

/** Joyaux historiques des niveaux 1 à 9 (noms conservés) ; au-delà, le joyau est celui de l'échelle. */
export const JOYAUX = Object.freeze([
  { niveau: 1, nom: 'Éclat', emoji: '✦' },
  { niveau: 2, nom: 'Étincelle', emoji: '✧' },
  { niveau: 3, nom: 'Cristal', emoji: '💎' },
  { niveau: 4, nom: 'Émeraude', emoji: '🟢' },
  { niveau: 5, nom: 'Saphir', emoji: '🔷' },
  { niveau: 6, nom: 'Rubis', emoji: '🔴' },
  { niveau: 7, nom: 'Diamant', emoji: '💠' },
  { niveau: 8, nom: 'Couronne', emoji: '👑' },
  { niveau: 9, nom: 'Joyau AWEN PRIMAL', emoji: '🌟' }
])

/** Échelle d'un niveau (entier ≥ 1). */
export function echelleDe(niveau) {
  const n = Math.max(1, Math.floor(Number(niveau) || 1))
  for (const e of ECHELLES) {
    if (n >= e.de && (e.a === null || n <= e.a)) return e
  }
  return ECHELLES[ECHELLES.length - 1]
}

/** XP minimum d'un niveau (entier ≥ 1) — pas de borne haute. */
export function xpDeNiveau(niveau) {
  const n = Math.max(1, Math.floor(Number(niveau) || 1))
  const e = echelleDe(n)
  return e.xp_depart + (n - e.de) * e.pas
}

/** Niveau atteint pour un XP donné (entier ≥ 1) — échelle TITANE-INFINITY sans fin. */
export function niveauDe(xp) {
  const v = Math.max(0, Math.round(Number(xp) || 0))
  let e = ECHELLES[0]
  for (const c of ECHELLES) if (v >= c.xp_depart) e = c
  const n = e.de + Math.floor((v - e.xp_depart) / e.pas)
  return e.a === null ? n : Math.min(e.a, n)
}

/** XP d'un état de progression : `xp` explicite sinon 10 XP par pourcent + 15 XP par étape faite. */
export function xpDeLEtat(etat = {}) {
  const xp = Number(etat.xp)
  if (Number.isFinite(xp) && xp >= 0) return Math.round(xp)
  const pct = Math.max(0, Math.min(100, Number(etat.pct) || 0))
  const faites = Math.max(0, Math.min(99, Number(etat.etapes_faites) || 0))
  return Math.round(pct * 10 + faites * 15)
}

/** Palier courant pour un XP donné : niveau, échelle, joyau, bornes et % franchi dans le palier. */
export function palierDe(xp) {
  const v = Math.max(0, Math.round(Number(xp) || 0))
  const niveau = niveauDe(v)
  const echelle = echelleDe(niveau)
  const historique = niveau <= JOYAUX.length ? JOYAUX[niveau - 1] : null
  const nom = historique ? historique.nom : echelle.joyau
  const emoji = historique ? historique.emoji : echelle.emoji
  const xp_palier = xpDeNiveau(niveau)
  const xp_suivant = xpDeNiveau(niveau + 1)
  const pct_palier = xp_suivant > xp_palier
    ? Math.round(((v - xp_palier) / (xp_suivant - xp_palier)) * 100)
    : 100
  return {
    xp: v,
    niveau,
    echelle: echelle.nom,
    echelle_titre: echelle.titre,
    joyau: nom,
    emoji,
    xp_palier,
    suivant: (niveau + 1) <= JOYAUX.length ? JOYAUX[niveau].nom : echelleDe(niveau + 1).joyau,
    xp_suivant,
    pct_palier: Math.max(0, Math.min(100, pct_palier))
  }
}

/** Résumé prêt pour le popup : champs `xp` du JSON d'état + une ligne de texte courte. */
export function resumeXp(etat = {}) {
  const p = palierDe(xpDeLEtat(etat))
  return {
    ...p,
    texte: `Niv.${p.niveau} ${p.emoji} ${p.joyau} · ${p.echelle} · ${p.xp}/${p.xp_suivant} XP`
  }
}
