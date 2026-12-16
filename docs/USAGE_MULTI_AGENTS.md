# WHISPER ECHO — guide multi-agents (panneau AWEN)

Le module `modules/popup-awen-echo/` reste le **propriétaire canonique** : aucun nouveau module ni
skill. Le panneau multi-agents est le fichier `awen_multi_agents.py`, qui réutilise le verre, le DPI
et la zone de travail de `awen_lock_progress.py`.

## 1. Fichier d'état partagé (un seul par équipe)

`AWEN_AGENTS.json` (chemin par défaut : `AWEN_POPUP_DIR` ou dossier courant ; `--etat-fichier` pour
le choisir) :

```json
{
  "equipe": "TWIN FLOW AWEN",
  "simulation": false,
  "agents": [
    {"id": "hermes-flash", "parent": null, "modele": "deepseek-flash", "mission": "LOCK FULL AUTO R3",
     "sous_mission": "MAJ AWEN COCKPIT", "etat": "actif", "pct": 88,
     "depuis": "2026-12-15T19:43:00-05:00", "resultat": null, "attente": null, "erreur": null},
    {"id": "sa-p3-maitres", "parent": "hermes-flash", "modele": "deepseek-flash",
     "mission": "AUDIT_PRIMAL_MAITRES", "etat": "termine", "resultat": "AUDIT_PRIMAL_MAITRES.json"}
  ],
  "notifications": [
    {"id": "n-...", "agent": "deepseek-pro", "message": "attente : lot à auditer",
     "famille": "attente", "cree": "2026-12-15T21:20:00+00:00"}
  ]
}
```

Règles : `etat` ∈ `actif | attente | termine | erreur` ; `pct` ∈ [0, 100] ou `null` (jamais
inventé, affiché `—`) ; `parent` regroupe le sous-agent sous son agent parent ; `depuis` donne la
durée affichée ; `simulation: true` ajoute le préfixe **SIMULATION** au titre ; `archive: true`
retire de l'affichage actif sans effacer l'historique.

## 2. Écrire l'état (un seul propriétaire par composant, verrou de fichier)

```powershell
py = "C:\Users\inves\AppData\Local\Python\pythoncore-3.14-64\python.exe"
$m = "C:\Dev\WHISPER-ECHO\modules\popup-awen-echo\awen_multi_agents.py"

& $py $m equipe   --etat-fichier $F --nom "TWIN FLOW AWEN"
& $py $m maj      --etat-fichier $F --agent hermes-flash --etat actif --pct 88 --modele deepseek-flash --mission "LOCK FULL AUTO R3"
& $py $m maj      --etat-fichier $F --agent sa-1 --parent hermes-flash --etat actif --modele deepseek-flash --mission "AUDIT"
& $py $m notifier --etat-fichier $F --agent deepseek-pro --message "lot à auditer" --famille attente
& $py $m retirer  --etat-fichier $F --agent sa-1        # archive, historique conservé
& $py $m resume   --etat-fichier $F                     # lecture JSON (+ _compte et _ordre groupé)
```

Chaque agent écrit sa **propre** entrée via `maj` (verrou `*.lock` + remplacement atomique).
Le panneau ne fait que lire (mtime) : aucune écriture concurrente.

## 3. Afficher le panneau

```powershell
pythonw awen_multi_agents.py --etat-fichier $F            # compact 380×96
pythonw awen_multi_agents.py --etat-fichier $F --ouvrir   # vue détaillée (hiérarchie) au démarrage
```

- Clic-glisser = déplacer (position sauvegardée dans `AWEN_POSITIONS.json` à côté de l'état).
- `[–]` ou double-clic = compact ↔ détaillé ; `[×]` = fermer (position sauvée).
- Ligne `✓ N terminés` = repliée/dépliée au clic.
- **Une seule instance** par fichier d'état (mutex Windows `Local\AWEN_ECHO_<sha1>`).
- Aucun vol de focus (`WS_EX_NOACTIVATE`, `overrideredirect`) ; `--discret auto` baisse l'opacité
  à 0,50 quand une fenêtre humaine occupe ≥ 90 % de l'écran.
- Anti-chevauchement : registre global `%LOCALAPPDATA%\AWEN_ECHO\AWEN_FENETRES.json` partagé par
  toutes les fenêtres AWEN (compactes et panneau). Au démarrage, une position en conflit est
  décalée ; après un changement de résolution, la position est bornée à la nouvelle zone.
- Multi-écrans : `--ecran N` (index trié par position) ; la zone de travail exclut la barre des tâches.

## 4. Priorité des notifications

`blocage`/`erreur` > `attente` > `info`. La plus prioritaire non expirée (< 12 s ; `--toast-secondes`)
remplace la ligne de détail. Les doublons (même agent, même texte) sont regroupés 60 s par
`notifier` ; la lecture déduplique aussi.

## 5. EVALS

- Logique + CLI (20 tests) : `python -m unittest test/popup_multi_agents.py`
  (1, 2, 4, 8, 16 agents, cycles, orphelins, pourcentage jamais inventé, notifications simultanées,
  priorité, expiration, dédup, placement sans chevauchement, changement d'écran, CLI, retrait).
- Runtime réel (22 cas) : `qa_popup_multi.py` (dossier `LIBELLULE_AUDITS/MAJ_AWEN_COCKPIT_20261215/
  EVALS_WHISPER_MULTI_AGENTS_20261215/`) — fenêtres visibles, zone respectée, zéro chevauchement,
  instance unique, focus inchangé, reprise sans perte, position bornée, agent retiré.
- Non-régression du dépôt : `npm test`.

## 6. Ce que Kevin lit d'un coup d'œil

Qui travaille (point coloré + id + modèle) · sur quoi (mission/sous-mission) · depuis combien de
temps (colonne droite) · à quel stade (`pct` ou `—`) · qui attend (`⚑ … attente`) · qui a terminé
(terminés repliés + ligne verte).

## 7. SENSEI EVO — procédure réutilisable (Hermes, ChatGPT, Codex, Cline, sous-agents)

**Déclarer un agent (3 commandes, aucun texte libre) :**

```powershell
& $py $m maj --etat-fichier $F --agent "<id-unique>" --parent "<id-parent ou vide>" --etat actif `
   --modele "<modele reellement executant>" --mission "<mission>" --sous-mission "<sous-mission>" --pct 10
# ... travail ...
& $py $m maj --etat-fichier $F --agent "<id-unique>" --etat termine --pct 100 --resultat "<fichier ou verdict>"
& $py $m notifier --etat-fichier $F --agent "<id-unique>" --message "<attente ou blocage>" --famille attente
```

**Règles de preuve** : `pct` n'est écrit que s'il est mesuré (sinon omettre = `—`) ; `etat` attente
+ `attente` texte dès qu'une réponse humaine est requise ; erreur = `etat erreur` + `erreur` texte +
`notifier --famille erreur` ; ne jamais réutiliser l'id d'un autre agent ; l'agent parent reste le
seul à écrire la mission globale ; un sous-agent terminé passe à `retirer` (archivé, historique gardé).

**Non-régression obligatoire après toute modification du module :**

```powershell
"C:\Users\inves\AppData\Local\Python\pythoncore-3.14-64\python.exe" -m unittest test/popup_multi_agents.py   # 25 cas
npm test                                                                                                     # 192 cas dépôt
python "…\MAJ_AWEN_COCKPIT_20261215\EVALS_WHISPER_MULTI_AGENTS_20261215\qa_popup_multi.py"                   # 22 cas runtime
```

**Critère de clôture SENSEI EVO** : guide à jour + les 3 suites vertes + une capture lue (panneau
avec hiérarchie et `—` sur un pct absent) + un reçu JSON horodaté. Aucune certification humaine
n'est prononcée par un agent.
