# JOYAUX AWEN PRIMAL — progression XP du popup WHISPER-ECHO · 1.2.0-rc.5

Module FORGE AWEN `joyaux-awen-primal` (kind `surface`, entrée `joyaux.mjs`).
Il transforme un état de progression (pourcentage + étapes) en **XP**, **niveau** et **joyau** ;
aucune dépendance, aucun réseau, aucune date — seul l'XP acquis compte.

Dans l’interface web, les 350 XP du palier Cristal illustrent uniquement la démo. La page connectée au serveur standard ou au [pilote local](PILOTE.md) ne charge aucune donnée XP. L’observateur Hermes ne calcule ni score ni pourcentage.

## Paliers-joyaux

| Niveau | Joyau | XP minimum | Emoji |
| --- | --- | --- | --- |
| 1 | Éclat | 0 | ✦ |
| 2 | Étincelle | 100 | ✧ |
| 3 | Cristal | 250 | 💎 |
| 4 | Émeraude | 450 | 🟢 |
| 5 | Saphir | 700 | 🔷 |
| 6 | Rubis | 1 000 | 🔴 |
| 7 | Diamant | 1 400 | 💠 |
| 8 | Couronne | 2 000 | 👑 |
| 9 | Joyau AWEN PRIMAL | 3 000 | 🌟 |

## API (module ESM, pur)

| Fonction | Entrée | Sortie |
| --- | --- | --- |
| `xpDeLEtat(etat)` | `{ xp }` ou `{ pct, etapes_faites }` | XP entier : `xp` s'il est fourni, sinon `10 × pct + 15 × étapes` (pct borné 0–100) |
| `palierDe(xp)` | nombre | `{ xp, niveau, joyau, emoji, xp_palier, suivant, xp_suivant, pct_palier }` |
| `resumeXp(etat)` | état | même objet + `texte` court pour le popup |

Exemple :

```js
import { resumeXp } from './modules/joyaux-awen-primal/joyaux.mjs'
resumeXp({ pct: 35 }).texte        // « Niv.3 💎 Cristal · 350/450 XP »
resumeXp({ xp: 3000 }).texte       // « Niv.9 🌟 Joyau AWEN PRIMAL · 3000 XP »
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
  "xp_texte": "Niv.3 💎 Cristal · 350/450 XP"
}
```

Le champ est ignoré s'il est absent : le popup reste compatible avec les états v5 existants.

## Tests

`npm test` exécute `test/joyaux.test.mjs` (paliers croissants, `xpDeLEtat` borné,
bornes exactes des paliers, format du texte). `npm run check` valide le registre des modules.
