/* JOYAUX AWEN PRIMAL — paliers-joyaux de la progression XP du popup WHISPER-ECHO.
 * Pur, sans dépendance, déterministe : mêmes entrées → même sortie.
 * Aucun délai, aucune date : on ne mesure que l'XP acquis. */

export const JOYAUX = Object.freeze([
  { niveau: 1, nom: 'Éclat', xp: 0, emoji: '✦' },
  { niveau: 2, nom: 'Étincelle', xp: 100, emoji: '✧' },
  { niveau: 3, nom: 'Cristal', xp: 250, emoji: '💎' },
  { niveau: 4, nom: 'Émeraude', xp: 450, emoji: '🟢' },
  { niveau: 5, nom: 'Saphir', xp: 700, emoji: '🔷' },
  { niveau: 6, nom: 'Rubis', xp: 1000, emoji: '🔴' },
  { niveau: 7, nom: 'Diamant', xp: 1400, emoji: '💠' },
  { niveau: 8, nom: 'Couronne', xp: 2000, emoji: '👑' },
  { niveau: 9, nom: 'Joyau AWEN PRIMAL', xp: 3000, emoji: '🌟' }
])

/** XP d'un état de progression : `xp` explicite sinon 10 XP par pourcent + 15 XP par étape faite. */
export function xpDeLEtat(etat = {}) {
  const xp = Number(etat.xp)
  if (Number.isFinite(xp) && xp >= 0) return Math.round(xp)
  const pct = Math.max(0, Math.min(100, Number(etat.pct) || 0))
  const faites = Math.max(0, Math.min(99, Number(etat.etapes_faites) || 0))
  return Math.round(pct * 10 + faites * 15)
}

/** Palier courant pour un XP donné, avec le % franchi dans le palier. */
export function palierDe(xp) {
  const v = Math.max(0, Math.round(Number(xp) || 0))
  let courant = JOYAUX[0]
  for (const j of JOYAUX) if (v >= j.xp) courant = j
  const suivant = JOYAUX.find(j => j.xp > courant.xp) || null
  const pct_palier = suivant
    ? Math.round(((v - courant.xp) / (suivant.xp - courant.xp)) * 100)
    : 100
  return {
    xp: v,
    niveau: courant.niveau,
    joyau: courant.nom,
    emoji: courant.emoji,
    xp_palier: courant.xp,
    suivant: suivant ? suivant.nom : null,
    xp_suivant: suivant ? suivant.xp : null,
    pct_palier: Math.max(0, Math.min(100, pct_palier))
  }
}

/** Résumé prêt pour le popup : champs `xp` du JSON d'état + une ligne de texte courte. */
export function resumeXp(etat = {}) {
  const p = palierDe(xpDeLEtat(etat))
  return {
    ...p,
    texte: p.suivant
      ? `Niv.${p.niveau} ${p.emoji} ${p.joyau} · ${p.xp}/${p.xp_suivant} XP`
      : `Niv.${p.niveau} ${p.emoji} ${p.joyau} · ${p.xp} XP`
  }
}
