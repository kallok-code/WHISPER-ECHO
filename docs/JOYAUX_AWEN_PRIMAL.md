# JOYAUX AWEN PRIMAL — échelles et progression XP du popup WHISPER-ECHO · 1.2.0-rc.6

Module FORGE AWEN `joyaux-awen-primal` (kind `surface`, entrée `joyaux.mjs`).
Il transforme un état de progression (pourcentage + étapes) en **XP**, **niveau**, **échelle** et **joyau** ;
aucune dépendance, aucun réseau, aucune date — seul l'XP acquis compte.

Dans l’interface web, les 350 XP du palier Cristal illustrent uniquement la démo. La page connectée au serveur standard ou au [pilote local](PILOTE.md) ne charge aucune donnée XP. L’observateur Hermes ne calcule ni score ni pourcentage.

## Échelles (Kevin, 2026-12-15)


| Échelle | Niveaux | Titre | Départ XP | Pas | Joyau de l'échelle |
| --- | --- | --- | ---: | ---: | --- |
| ÉCHO | 1 – 10 | Formation ÉCHO SYNC | 0 | 80 | 🌊 Écho |
| PRIMAL | 11 – 25 | Maîtrise du vivant | 800 | 100 | 🦋 Primal |
| AWEN | 26 – 50 | Pleine conscience — kundalini, spiritualité | 2 300 | 200 | ✨ Awen |
| TITANE-INFINITY | 51 – ∞ | Maîtrise et compréhension du temps et de la chronologie | 7 300 | 400 | ♾️ Titane |

`xp(niveau) = xp_depart + (niveau − de) × pas` ; aucune borne haute (TITANE-INFINITY continue sans fin).

## Joyaux historiques (niveaux 1 à 9)

| Niveau | Joyau | Emoji |
| --- | --- | --- |
| 1 | Éclat | ✦ |
| 2 | Étincelle | ✧ |
| 3 | Cristal | 💎 |
| 4 | Émeraude | 🟢 |
| 5 | Saphir | 🔷 |
| 6 | Rubis | 🔴 |
| 7 | Diamant | 💠 |
| 8 | Couronne | 👑 |
| 9 | Joyau AWEN PRIMAL | 🌟 |

À partir du niveau 10, le joyau affiché est celui de l'échelle (Écho, Primal, Awen, Titane).

## API (module ESM, pur)

| Fonction | Entrée | Sortie |
| --- | --- | --- |
| `xpDeLEtat(etat)` | `{ xp }` ou `{ pct, etapes_faites }` | XP entier : `xp` s'il est fourni, sinon `10 × pct + 15 × étapes` (pct borné 0–100) |
| `xpDeNiveau(niveau)` | entier ≥ 1 | XP minimum du niveau (pas de borne haute) |
| `niveauDe(xp)` | nombre | niveau entier ≥ 1 |
| `echelleDe(niveau)` | entier ≥ 1 | `{ id, nom, de, a, xp_depart, pas, joyau, emoji, titre }` |
| `palierDe(xp)` | nombre | `{ xp, niveau, echelle, echelle_titre, joyau, emoji, xp_palier, suivant, xp_suivant, pct_palier }` |
| `resumeXp(etat)` | état | même objet + `texte` court pour le popup |

Exemples :

```js
import { resumeXp, xpDeNiveau, echelleDe } from './modules/joyaux-awen-primal/joyaux.mjs'
resumeXp({ xp: 1165 }).texte      // « Niv.14 🦋 Primal · PRIMAL · 1165/1200 XP »
resumeXp({ xp: 7300 }).texte      // « Niv.51 ♾️ Titane · TITANE-INFINITY · 7300/7700 XP »
xpDeNiveau(26)                    // 2300
echelleDe(30).nom                 // 'AWEN'
```

## Branchement popup `awen_lock_progress.py`

Le JSON d'état du popup accepte un champ optionnel `xp_texte` ; s'il est présent, une ligne
or s'ajoute sous le message :

```json
{
  "etape": "FORGE WHISPER-ECHO",
  "pct": 42,
  "emoji": "🔮",
  "etapes_faites": 4,
  "etapes_total": 9,
  "message": "GÉOMÉTRIE + joyaux",
  "xp_texte": "Niv.14 🦋 Primal · PRIMAL · 1165/1200 XP"
}
```

Le champ est ignoré s'il est absent : le popup reste compatible avec les états v5 existants.

## Tests

`npm test` exécute `test/joyaux.test.mjs` (4 échelles continues, bornes exactes de `xpDeNiveau`,
`niveauDe` sur toute la table, joyaux 1–9 puis joyau d'échelle, texte du popup).
`npm run check` valide le registre des modules.
