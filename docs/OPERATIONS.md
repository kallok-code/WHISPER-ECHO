# Exploitation locale · 1.2.0-rc.5

## Démarrer / arrêter

Le serveur standard lancé par `node src/cli.mjs` utilise des clés et une interface d’administration. Le [pilote local](PILOTE.md) ouvre `pilot.sqlite` dans un profil privé sur un port dynamique, sans administration, Telegram ni webhooks sortants. Le code à usage unique expire après deux minutes. Une nouvelle association réussie renouvelle le secret et conserve la boîte.

Pour ouvrir le pilote depuis les sources, lancer `node scripts/ouvrir-pilote.mjs`. Le lanceur `Ouvrir-Whisper.cmd` appartient à la distribution portable. Garder le même mode de lancement pour retrouver le profil correspondant. Le [raccordement quotidien à Hermes](QUOTIDIEN.md) est facultatif et indépendant du serveur standard.

Utiliser un seul processus serveur par base. Les abonnements SSE, les tickets et les compteurs de débit restent en mémoire et disparaissent à l’arrêt. Le quota mensuel persiste dans SQLite.

```sh
node src/cli.mjs                 # port 8788, 127.0.0.1, data/whisper.db
WHISPER_PORT=9000 node src/cli.mjs
```

Sortie JSON au démarrage : `url`, `admin_key_file` (ou `admin_key_ephemeral`), `started_at`. `SIGINT`/`SIGTERM` ferment proprement le serveur et SQLite.

Avant la première ouverture d’une ancienne base, consulter la [migration de format](MIGRATIONS.md) et effectuer une [sauvegarde vérifiée](RECOVERY.md). Tester la restauration dans un dossier isolé.

## Créer des données de test isolées

Pour une découverte visuelle, ouvrir directement [la démo autonome](../samples/whisper-design-sample.html). Pour un essai avec des données SQLite, `npm run seed` crée un dossier aléatoire dans le répertoire temporaire. Il utilise une base distincte du serveur et du pilote, sans créer de clé d’administration. La sortie JSON fournit notamment `data_dir`, `db` et `keys_file`. Pour servir cette base d’essai, utiliser un terminal séparé avec `WHISPER_DATA_DIR` réglé sur la valeur de `data_dir` et `WHISPER_DB` absent, puis lancer `node src/cli.mjs`. Le serveur standard génère alors sa propre clé d’administration si nécessaire. Les clés applicatives de test restent dans `demo-keys.json`, demandé en mode `0600` sur les systèmes qui le permettent. Contrôler les permissions effectives sous Windows. Protéger le dossier et le supprimer à la fin de l’essai, après fermeture de la base.

## Données

- `data/whisper.db` — SQLite WAL (+ `-wal`, `-shm`). Ignoré par git.
- `data/admin.key` contient la clé d’administration locale si elle n’est pas fournie par `WHISPER_ADMIN_KEY`. Protéger le dossier et vérifier les droits effectifs du système.
- Pour une sauvegarde à chaud, utiliser `node src/recovery.mjs backup data/whisper.db archives/instantane.db` après préparation du répertoire privé. Vérifier l’archive selon le [guide de reprise](RECOVERY.md).
- Conserver l’archive brute hors ligne. Une ancienne copie peut contenir des accès révoqués et des livraisons en attente. La restauration en quarantaine neutralise les accès et les destinations. Contrôler la copie avant toute réutilisation.

## Destinations des webhooks

Le serveur refuse toute destination par défaut. Avant le lancement, définir `WHISPER_WEBHOOK_TARGETS` avec un tableau JSON d’URL exactes, chemin inclus. Exemple de format pour un récepteur fictif.

```json
["https://example.org/rapport"]
```

Utiliser au plus 128 destinations avec un nom DNS public en HTTPS sur le port 443 par défaut. Exclure identifiants, paramètres de requête et fragment. À chaque tentative, le serveur exige une résolution DNS contenant uniquement des adresses publiques. Il fixe une adresse validée pour la connexion, conserve le nom du service pour TLS et refuse les redirections. La boucle locale est réservée aux tests isolés hors de la ligne de commande du serveur. Une destination autorisée nécessite encore un abonnement actif et un plan admissible.

## Livraisons en attente

Le serveur enregistre les corps des webhooks dans `webhook_outbox`. Chaque tentative est réservée avant son envoi et inscrite dans `webhook_deliveries`. Une réponse 2xx clôt la livraison. Après une interruption, une tentative restée sans réponse peut être marquée `unknown`. Vérifier l’effet chez le destinataire avant toute intervention manuelle.

Un cycle inclut le premier envoi et les nouvelles tentatives. `WHISPER_WEBHOOK_ATTEMPTS` accepte un entier de 1 à 6, avec 2 par défaut. Après un échec temporaire, l’attente double à partir de 250 ms, puis 500 ms, 1 s, 2 s et 4 s selon le plafond. Au redémarrage, seules les livraisons encore admissibles dans la file active reprennent.

### Reprise manuelle

Une destination refusée ou un cycle épuisé place la livraison dans `webhook_dead_letters`. Aucun rejeu automatique. Seul le code local autorisé qui détient l’instance `core` peut demander la reprise. Aucune route HTTP ne l’expose.

1. Consulter `core.listFailedDeliveries()` pour repérer le `delivery_id`. La liste exclut le corps et l’URL.
2. Vérifier l’effet chez le destinataire, corriger la cause puis sélectionner explicitement la livraison à reprendre.
3. Appeler `core.replayDelivery(deliveryId)`. Le serveur revérifie les droits, la destination et la validité du message. Seul `true` confirme le retour en file pour un nouveau cycle.
4. Attendre `await core.whenIdle()`, puis consulter les reçus et confirmer l’effet chez le destinataire. Le corps et les identifiants restent stables pour le [dédoublonnage](API.md#livraison-et-dédoublonnage).

## Rétention

Le plan à la création fixe la durée maximale de conservation. Le serveur exclut les éléments expirés avant la purge, exécutée à l’ouverture, toutes les 60 secondes et toutes les 50 créations.

Le rejet est une mise à jour logique. À la purge de la notification, SQLite supprime les livraisons en attente, les échecs conservés et les reçus de tentatives liés à son identifiant. La suppression du webhook, la révocation de la clé ou le retrait du droit aux webhooks par changement de plan suppriment aussi les corps des livraisons en attente ou en échec. Les compteurs mensuels, le journal administratif et les anciennes sauvegardes restent distincts. La suppression SQL ne garantit pas l’effacement des copies sur disque.

## Journal administratif

Les modifications effectives des clés sont inscrites dans la table locale `admin_audit` avec leur identifiant de requête et leur date UTC. L’action `create` consigne le plan initial, `plan` les deux plans, `rotate` le renouvellement de la clé active et `revoke` le passage de `active` à `revoked`. Chaque modification et son entrée de journal partagent la même transaction. Si l’écriture du journal échoue, le changement est annulé. Le journal ne contient ni jeton ni corps de requête. Pour le consulter sur une copie privée en lecture seule, utiliser la requête suivante.

```sql
SELECT id, created_at, action, key_id, request_id, before_value, after_value
FROM admin_audit ORDER BY id DESC LIMIT 50
```

Les déclencheurs autorisent uniquement l’ajout de lignes. Le service ne purge pas ce journal automatiquement. Un accès au fichier ou au schéma permet d’en modifier les protections. Protéger la base et ses sauvegardes.

## Clés et rotation

L’[exemple PowerShell](API.md#premier-aller-retour-avec-powershell) crée une clé pour l’essai, vérifie la lecture d’une notification puis permet sa révocation. Les exemples ci-dessous utilisent un interpréteur de commandes POSIX. La réponse d’émission contient la clé en clair. Garder cette sortie hors des journaux.

```sh
ADMIN=$(cat data/admin.key)
# émettre
curl -sS -X POST http://127.0.0.1:8788/v1/admin/keys -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' -d '{"name":"hermes-local","plan":"business","scopes":["notify:write"]}'
# lister (jamais de secret)
curl -sS http://127.0.0.1:8788/v1/admin/keys -H "Authorization: Bearer $ADMIN"
# Renseigner KEY_ID avec l’identifiant de la clé visée et choisir une seule opération.
# révoquer
curl -sS -X POST "http://127.0.0.1:8788/v1/admin/keys/$KEY_ID/revoke" -H "Authorization: Bearer $ADMIN"
# changer de plan
curl -sS -X POST "http://127.0.0.1:8788/v1/admin/keys/$KEY_ID/plan" -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' -d '{"plan":"premium"}'
```

Le champ `last_used_at` évite les écritures rapprochées pour une même clé. Il peut retarder de près d’une minute sur le dernier appel et ne constitue pas un journal des accès.

Pour conserver les droits, le quota et les notifications, utiliser [la rotation du secret](ROTATION.md) sur la même identité. Émettre une clé distincte crée une autre boîte. La rotation ou la révocation ferme les flux et invalide les tickets de cette instance. La déconnexion du navigateur ne révoque aucune clé.

## Supervision

- `GET /health` — liveness (200 si le processus répond).
- `GET /ready` — SQLite `ok` + nombre de modules chargés.
- `GET /v1/stats` (clé) — total, non-lus, par source et niveau.
- `GET /v1/usage` exige `notify:read` ou l’administration. Sans lecture, l’API renvoie 403, masque le champ `usage` de `/v1/me`, les en-têtes `X-Quota-*` et les détails de consommation du 402.
- `webhook_deliveries` — journal des tentatives de webhooks (statut, code HTTP, erreur, tentative).

## Observabilité et erreurs

Le [journal des requêtes HTTP](JOURNAL.md) du serveur standard est activé par `WHISPER_REQUEST_LOG=1`. Pour une mesure bornée, suivre le [guide d’endurance](ENDURANCE.md).

- `X-Request-Id` renvoyé sur chaque réponse ; les erreurs 500 ne détaillent pas l'interne au client (journal côté processus, `quiet:false` en CLI).
- En cas de `429` : respecter `Retry-After`. En cas de `402` : quota mensuel atteint (changer de plan ou attendre la période suivante UTC).

## Réseau et TLS

Le serveur écoute sur `127.0.0.1` et ne fait pas TLS. Avant d’envisager un accès distant, vérifier les points suivants.

1. Reverse proxy HTTPS (Caddy/Nginx) → `http://127.0.0.1:8788`.
2. Secrets Telegram et webhooks en HTTPS public uniquement.
3. Ajouter l'origine du front dans `WHISPER_CORS_ORIGINS` si servi sur un autre domaine.
4. Ne jamais écrire `WHISPER_HOST=0.0.0.0` sans pare-feu ni proxy.

## Overlay sur le bureau (Windows)

Le paramètre `?overlay=1` prépare la page pour un hôte WebView2 ou WPF transparent. L’hôte doit fournir la fenêtre, la gestion des clics et le comportement au premier plan. Le [pont de suivi](../modules/popup-awen-echo/README.md) fournit un autre parcours avec fichier local et lecteur Python facultatif. Le rendu Windows reste à vérifier dans l’environnement cible.

## Dépannage

| Symptôme | Vérifier |
| --- | --- |
| Le sonar ne joue pas | `prefers-reduced-motion` (fallback halo statique), onglet actif, événement SSE `ready` — inspecter le DOM `.sonar.is-active` |
| Le bouton néon n'apparaît pas | un écho non lu existe (`unreadCount > 0`), panneau fermé ; vérifier `#echo-beacon.hidden` |
| `/v1/stream` 401 | ticket expiré (60 s) ou déjà utilisé → redemander `POST /v1/stream/ticket` |
| `402 quota_exceeded` | Vérifier `GET /v1/usage` avec un accès en lecture ou contacter l’administration. |
| Webhook non reçu | Consulter les [échecs conservés](#reprise-manuelle), puis vérifier `webhooks` actif + événement abonné, `webhook_deliveries`, URL HTTPS autorisée et résolution publique, signature vérifiée côté client |
| Hook Telegram 429 | Attendre `Retry-After` et vérifier les [compteurs de connexion et de clé](API.md#hook-telegram). |
| Hook Telegram 503 | `WHISPER_TELEGRAM_SECRET` et `WHISPER_TELEGRAM_KEY` définis, clé active avec scope `notify:write` |
