# Module AWEN ECHO — popups flottants pour Hermes

Les fenêtres Windows affichent une alerte ou l’état d’une tâche. L’anneau et le décompte des étapes exigent des mesures explicites. Les fenêtres, la lecture historique et les outils vocaux sont facultatifs. Le [pilote dans le navigateur](../../docs/PILOTE.md) fonctionne seul.

## Pont local facultatif depuis WHISPER-ECHO

Depuis la racine, avec Node 24.2 ou plus récent, tester sans base Hermes ni clé réelle.
Le test crée un serveur temporaire sur la boucle locale, une base en mémoire et
des notifications synthétiques. Il retire son dossier temporaire à la fin.

```powershell
node --test test/popup.test.mjs
```

Pour vérifier aussi le lecteur Python avec Tkinter, sans ouvrir de fenêtre,
activer `$env:WHISPER_TEST_POPUP_TK='1'` dans le terminal du test avant la commande.

Sur le serveur standard, utiliser une clé applicative avec `notify:read` pour la même boîte que l’émetteur Hermes.
Fournir cette clé applicative par l’environnement `WHISPER_POPUP_KEY` du pont.
Le pont interroge au plus les 100 dernières notifications Hermes de cette clé sur
`127.0.0.1`, port `WHISPER_PORT` ou 8788. Il n’ouvre aucune conversation.
Le producteur appelle `POST /v1/ingest/hermes`. Sans `data.task_id`, le titre et
le message sont repris sur le poste. Réserver ce flux aux textes destinés à l’écran.
Seuls un pourcentage explicite entre 0 et 100 et une paire de compteurs cohérents
permettent d’afficher une progression.

```json
{"title":"Vérification","message":"En cours","data":{"pct":40,"etapes_faites":2,"etapes_total":5}}
```

```powershell
$module = 'modules/popup-awen-echo'
$state = Join-Path $env:LOCALAPPDATA 'WHISPER-ECHO'
node "$module/bridge.mjs" $state
python "$module/awen_lock_progress.py" --etat-fichier "$state/WHISPER_HERMES.json"
```

### Suivre une tâche du plugin Hermes

Exemple synthétique d’un début de tâche transmis par le plugin.

```json
{"title":"Hermes","data":{"task_id":"00112233445566778899aabbccddeeff","phase":"started","seq":1}}
```

Le pont utilise la phase `started` avec `seq=1`, puis `completed`, `failed` ou
`cancelled` avec `seq=2`. Seuls le début de l’identifiant (8 caractères), un libellé
fixe et l’état de la tâche apparaissent. Le texte libre, les données de session,
les XP et les pourcentages sont écartés. Les paliers JOYAUX restent distincts.

Pour suivre un identifiant précis dans un terminal séparé, remplacer l’exemple
par les 32 caractères hexadécimaux de la tâche. En JavaScript, le même filtre
est disponible via `syncPopup({ port, token, dir, taskId })`.

```powershell
node "$module/bridge.mjs" $state --watch --task-id 00112233445566778899aabbccddeeff
```

En l’absence de filtre, le pont choisit l’événement pertinent le plus récent
dans l’ordre de réception. Dans la fenêtre des 100 événements, une fin prévaut
sur un début tardif pour la même tâche et un doublon garde l’heure initiale.
Des fins contradictoires donnent un état inconnu. Une tâche filtrée absente de
cette fenêtre reste inconnue. Le pont n’entretient aucun historique hors de la
fenêtre de lecture. Utiliser un seul pont par dossier.

### Fraîcheur et arrêt

La date `maj` provient de la réception par l’API. La relire ne la renouvelle pas.
`observed_at` date la vérification. Les valeurs sont en UTC.
Le fichier atomique `WHISPER_HERMES.json` reste sur le poste. La fenêtre réévalue
son âge même si le fichier ne change plus.

| État | Signification |
|---|---|
| `fresh` | Événement reçu il y a moins de 120 secondes. |
| `stale` | Événement âgé d’au moins 120 secondes. Le statut affiché est périmé, sans conclusion sur la tâche. |
| `unknown` | Événement absent, incohérent, daté dans le futur ou lecture API en erreur. |
| `stopped` | Arrêt volontaire du pont ou absence de signal pendant 20 secondes en mode suivi. Cela ne signifie pas que la tâche a été annulée. |

Le mode `--watch` effectue une lecture toutes les six secondes environ, imputée
au quota de débit. Ctrl+C arrête le suivi. Sur erreur API, il faut relancer la
commande. Une lecture ponctuelle n’attend aucun signal ultérieur. Le pont
ne démarre ni microphone, ni voix, ni lecteur de sessions.

## Fichiers

| Fichier | Rôle |
|---|---|
| `awen_echo_popup.py` | notification (anneau/emoji/étapes) — `--emoji --titre --message --niveau --progression --etape --secondes` |
| `awen_lock_progress.py` | **popup de suivi flottant** (v4) : lit un JSON d'état ; clic-glisser = déplacer, `[–]`/double-clic = agrandir/réduire, `[×]` = fermer |
| `awen_lock_progress_updater.py` | Lecture périodique des sessions explicitement choisies dans une base SQLite locale et écriture des fichiers `LOCK_PROGRESS*.json` |
| `awen_echo_voice.py` | TTS local **voix Liora** (`POST 127.0.0.1:8783/api/p2/tts` → WAV → lecture) |
| `awen_echo_voice_loop.py` | Capture volontaire du microphone, détection du silence et transcription locale sur demande |

## État JSON attendu (par le popup de suivi)

```json
{ "etape": "SCAN LOCAL", "pct": 42, "emoji": "🔎", "etapes_faites": 4,
  "etapes_total": 9, "message": "24 dépôts mesurés" }
```

Champ optionnel `xp_texte` (JOYAUX AWEN PRIMAL) : s'il est présent, une ligne or s'ajoute sous le
message (« Niv.3 💎 Cristal · 350/450 XP »). Voir `docs/JOYAUX_AWEN_PRIMAL.md`.

## Outils historiques autonomes

### Activité de sessions choisies

Depuis le dossier du module, définir `AWEN_HERMES_DB` pour une base locale autorisée et `AWEN_POPUP_DIR` pour un répertoire privé hors du dépôt. Choisir explicitement au moins un identifiant. La lecture historique ne choisit aucune session automatiquement. Les titres sont masqués par défaut. `AWEN_SESSION_TITLE=1` autorise leur affichage dans les fichiers et les fenêtres. Le volume de messages renseigne sur l’activité, sans mesurer le travail accompli.

| Identifiant choisi | Fichier de suivi |
| --- | --- |
| `AWEN_LOCK_ID` | `LOCK_PROGRESS.json` |
| `AWEN_SESSION_ID` | `LOCK_PROGRESS_SESSION1.json` |

Lancer `python awen_lock_progress_updater.py` dans un terminal dédié. Dans un autre terminal ouvert dans le même dossier avec les mêmes variables, exécuter seulement la ligne correspondant au fichier souhaité.

```powershell
pythonw awen_lock_progress.py --etat-fichier (Join-Path $env:AWEN_POPUP_DIR 'LOCK_PROGRESS.json')
pythonw awen_lock_progress.py --etat-fichier (Join-Path $env:AWEN_POPUP_DIR 'LOCK_PROGRESS_SESSION1.json') --y-offset 182
```

Arrêter le lecteur de sessions avec Ctrl+C et fermer les fenêtres séparément. Les fichiers de suivi peuvent rester sur disque.

### Voix et microphone

Le script `awen_echo_voice_loop.py` requiert Windows, `winsound`, `ffmpeg` disponible dans le chemin de recherche et un microphone DirectShow choisi via `AWEN_MIC`. Le lancer uniquement pour une capture volontaire. Les octets audio restent en mémoire dans cette boucle. Le paramètre `--avec-texte` demande la transcription à un service local sur `127.0.0.1:8794/transcribe` et permet l’affichage du texte dans la sortie JSON. Protéger les sorties du terminal et vérifier séparément la conservation des données par les services locaux.

La synthèse vocale suppose un service compatible sur `127.0.0.1:8783/api/p2/tts`. Le script autonome `awen_echo_voice.py` écrit un fichier WAV dans son dossier de sortie. Garder le répertoire de sortie privé.

## Dépendances

Les fenêtres demandent Windows, Python 3.11 ou plus récent et Tkinter. Les services vocaux et `ffmpeg` ne sont pas nécessaires pour afficher une fenêtre.

## Réglages visuels

Palette : fond `#060d14`, panneau `#0b1a24`, cyan `#7fe8ff`, or `#efd294`,
encre `#ebf3ff`, gris `#8fa6b4`. Animations : easing de l'anneau, reflet glissant sur
la barre — aucun mouvement aléatoire.

## Panneau multi-agents (WHISPER ECHO)

Le fichier `awen_multi_agents.py` (même module) affiche une équipe d'agents et de sous-agents
depuis un état partagé `AWEN_AGENTS.json` : hiérarchie parent → sous-agents, états colorés,
modèle réel, mission, durée, pourcentage (jamais inventé : `—` si absent), notifications
priorisées et dédupliquées, terminés repliés, instance unique, aucun vol de focus, position
persistée et anti-chevauchement avec les autres fenêtres AWEN. Guide complet, CLI d'écriture
(`maj`, `notifier`, `retirer`, `equipe`, `resume`), exemples et EVALS :
[docs/USAGE_MULTI_AGENTS.md](../../docs/USAGE_MULTI_AGENTS.md).

Les bulles compactes `awen_lock_progress.py` inscrivent désormais leur rectangle dans le registre
global `%LOCALAPPDATA%\AWEN_ECHO\AWEN_FENETRES.json` (même mécanisme partagé), ce qui évite
tout chevauchement entre panneau et bulles.
