# WHISPER · Observateur natif pour Hermes

Le module Python envoie le début et la fin d’un tour à un serveur WHISPER sur la boucle locale. Il ne modifie aucune réponse et ne décide jamais de l’autorisation d’une action. Le serveur et la fenêtre fonctionnent séparément.

## Essai isolé

Pour tester les observateurs sans modèle ni accès externe, avec un récepteur sur 127.0.0.1 et une base SQLite temporaire, lance `python -B scripts/qa-hooks.py`. Pour l’essai intégré, la commande `node scripts/qa-hermes.mjs` requiert Windows, le Python de l’environnement Hermes dans `HERMES_HOME/hermes-agent/venv`, un Ollama local déjà actif avec `llama3.2:latest`, Chrome et Puppeteer. Active `WHISPER_QA_LOCAL_MODEL=1` pour ce seul essai et indique le chemin de Chrome dans `WHISPER_QA_BROWSER` le cas échéant. Le test utilise un profil provisoire et une clé éphémère, crée sa propre base en mémoire puis les retire. Il ne configure pas tes prochains tours.

## Raccordement à un profil choisi

1. Démarre WHISPER sur 127.0.0.1. Pour un essai à un seul opérateur, crée une clé applicative limitée à `notify:read`, `notify:write` et `stream`. Les boîtes actuelles sont cloisonnées par clé. Choisis la même boîte pour les trois composants sur un poste de confiance. N’utilise pas de clé administrateur dans le client ou le module.
2. Dans un profil de test, place le dossier `whisper-echo` comportant `plugin.yaml` et `__init__.py` dans le répertoire plugins de ce profil. Ajoute son nom à la liste existante `plugins.enabled` sans écraser d’autres entrées. La version d’Hermes doit transmettre un identifiant de tour aux deux observateurs. Vérifie l’extension avec le diagnostic natif disponible dans cette version.
3. Fournis la clé à l’environnement du processus Hermes via `WHISPER_HERMES_KEY` et le numéro de port via `WHISPER_PORT` (8788 par défaut). Ouvre un nouveau processus du profil choisi. Ne place pas le secret dans les arguments, le dépôt ou les journaux. Le transport cible exclusivement 127.0.0.1 et ne suit pas de redirection.
4. Ouvre la page locale du serveur et connecte la clé applicative. Pour la vue Windows, lie le [pont](../../../modules/popup-awen-echo/README.md) à cette boîte dans un autre processus via `WHISPER_POPUP_KEY`. Lance une tâche inoffensive. La liste montre deux événements corrélés. Une fin réussie confirme le tour du modèle. Elle ne confirme pas à elle seule l’effet métier d’un outil.
5. Pour revenir en arrière, termine les processus d’essai, retire uniquement l’entrée ajoutée au profil de test, retire les variables temporaires et révoque la clé du pilote. Les sessions déjà lancées conservent leurs modules jusqu’à leur propre arrêt. N’interromps pas les autres sessions.

## Contrat et limites

Les seules phases émises sont `started` (séquence 1), puis `completed`, `failed`, `cancelled` ou `unknown` (séquence 2). En cas d’interruption, l’annulation prime sur le succès. Les événements ne transportent ni texte de conversation, ni identifiant natif, ni nom du modèle. En mode volatil, le repère pseudonyme change entre processus. La durée et l’existence d’une activité restent déductibles.

Le transport vers l’API est asynchrone. La mémoire des transitions couvre 2 048 tours par processus. Par défaut, la file volatile accepte 128 événements. Le module effectue au plus deux tentatives brèves par envoi lors d’une erreur réseau ou serveur. Une coupure peut perdre un événement en mémoire. L’absence de fin ne vaut jamais réussite.

### Reprise facultative avec SQLite

Pour activer la reprise dans le profil choisi, définir `WHISPER_HERMES_OUTBOX` avant son lancement. Utiliser un **chemin absolu local** vers un fichier dédié, dans un répertoire privé existant hors du dépôt. Exemple PowerShell pour le processus courant sur Windows.

```powershell
$env:WHISPER_HERMES_OUTBOX = Join-Path $env:LOCALAPPDATA 'whisper-hermes-outbox.db'
```

Le fichier peut être créé au premier usage. Un chemin invalide, une base étrangère ou une erreur d’ouverture désactive l’observateur pour cette instance. Il n’envoie rien en mode dégradé. Ne pas utiliser une base Hermes, une base de production WHISPER, une clé administrateur ou un lecteur réseau. Prévoir un fichier distinct par profil pour éviter le partage de la capacité.

- Chaque observation admise est déposée en SQLite avant de rendre la main. Une contention de verrou attend au plus 50 ms par opération SQLite. Le temps d’écriture dépend aussi du disque. Le fil d’agent n’attend aucune réponse HTTP.
- Le fichier contient au plus 128 événements en attente, tous compartiments confondus. Une file pleine refuse les nouvelles entrées. Les événements expirent après 120 secondes. La purge logique s’effectue au prochain accès, y compris après une fermeture. Aucun effacement physique immédiat n’est garanti.
- Les colonnes se limitent à l’ordre, l’empreinte du compartiment, l’identifiant pseudonyme, la phase, la séquence, l’expiration et le bail. Deux HMAC-SHA-256 distincts dérivés de la clé et du port isolent le compartiment et stabilisent les identifiants. La clé, les identifiants Hermes bruts et la conversation ne sont pas enregistrés. Les données locales ne sont pas chiffrées par le module.
- Au lancement, le fil secondaire reprend le premier événement éligible pour la même clé et le même port, même sans nouveau tour. Un bail de huit secondes protège la tête de file en cas de concurrence ou d’arrêt brutal. Un autre compartiment ne peut pas reprendre cet envoi. L’ordre suit les dépôts dans ce compartiment.
- Le récepteur doit répondre HTTP 200 ou 201 avec un `id` JSON non vide. Une réponse perdue ou une panne serveur entraîne une nouvelle tentative avec la même valeur `Idempotency-Key`. Après les deux essais brefs, les pauses passent de 2 à 4, 8, 16 puis 30 secondes au maximum, dans la limite de validité. Un refus HTTP 3xx ou 4xx suspend les envois de cette instance jusqu’à un nouveau lancement. Corriger d’abord la cause du refus.
- Une interruption avant dépôt, une saturation, une expiration ou une erreur disque peuvent perdre une transition. Le redémarrage reprend les événements déjà déposés et ne reconstitue aucune fin manquante. Le dédoublonnage dépend de la conservation des identifiants par le serveur. Un accusé HTTP confirme la réception par l’API, sans prouver l’affichage sur un poste.

Pour revenir à la file volatile au prochain lancement, retirer uniquement la variable `WHISPER_HERMES_OUTBOX` du profil concerné. Le fichier local reste sur le poste. Les anciens événements restent limités par leur expiration. La file des destinations webhook du serveur intervient seulement après réception par l’API. Aucun microphone, abonnement global ou appel vocal ne fait partie de cette extension.
