# Architecture — WHISPER-ECHO · 1.2.0-rc.5

## Vue d'ensemble

Le serveur local reçoit les requêtes d’ingestion, valide les droits et écrit les notifications dans SQLite. Les clients web lisent la liste et suivent le flux SSE. Les livraisons sortantes des webhooks disposent de leur propre file persistante. L’échantillon autonome simule les événements en mémoire.

- **Un processus Node 24**, zéro dépendance npm (`node:http`, `node:sqlite`, `node:crypto`).
- **`src/core.mjs`** — cœur métier : clés/profils de plan, quotas, limitation de débit, notifications, bus SSE (tickets + abonnés), webhooks, chat. Testable sans HTTP.
- **`src/server.mjs`** — routeur HTTP, authentification, en-têtes de sécurité/CORS, statique, hook Telegram, flux SSE, gestion d'erreurs normalisée.
- **`src/store.mjs`** — SQLite en mode WAL (`data/whisper.db`) : `api_keys`, `notifications`, `usage`, `webhooks`, `webhook_outbox`, `webhook_deliveries`, `webhook_dead_letters` et journal administratif.
- **`src/validate.mjs`** — validation stricte des entrées (listes d'erreurs par champ, 422).
- **`src/security.mjs`** — génération de clés `wsk_…`/`wadm_…`, SHA-256, comparaison à temps constant, HMAC webhooks.
- **`src/plans.mjs`** — chargement du catalogue `config/plans.json` et validation des plans.
- **`src/modules.mjs`** — chargeur **FORGE AWEN** : lit `modules/registry.json`, valide chaque `module.json`, n'importe que des entrées contenues dans le dossier `modules/`.
- **`src/openapi.mjs`** — spécification OpenAPI 3.1 générée depuis les plans et le registre chargé.
- **`public/`** — interface : `index.html`, `whisper.css` (design system), `whisper.js` (SSE, sonar, panneau, chat, mode échantillon).
- **`samples/`** — échantillon autonome généré et références de conception.
- `src/cli.mjs` démarre le serveur standard avec administration. `src/pilot.mjs` ouvre une [boîte pilote](PILOTE.md) distincte, avec association à usage unique, sans clé admin ni sortie webhook.
- Le [raccordement Hermes facultatif](QUOTIDIEN.md) passe par une file SQLite locale distincte. Le pilote importe les phases disponibles au démarrage et en cours de session. Le texte des conversations reste exclu de cette liaison.
- `src/permissions.mjs` déclare les droits par méthode et route protégée. Les commandes du chat exigent aussi les droits de chaque opération.
- `src/admin-audit.mjs` définit le journal local des modifications de clés.
- `src/telegram-limit.mjs` borne les demandes par adresse de connexion et par instance avant la vérification du secret.

Après migration, la connexion réutilise un ensemble borné de requêtes préparées. Les paramètres et les résultats sont propres à chaque exécution.

La [migration SQLite](MIGRATIONS.md) contrôle le format de stockage. La [rotation](ROTATION.md) conserve le propriétaire de la boîte. Le [journal HTTP](JOURNAL.md) est facultatif et distinct du journal administratif.

## Décisions et raisons

| Décision | Raison |
| --- | --- |
| SQLite `node:sqlite`, pas de serveur DB | Stockage local en mode WAL avec sauvegarde par l’API SQLite |
| Zéro dépendance npm | surface d'attaque réduite, installation immédiate, pas de lockfile à maintenir |
| Ticket SSE à usage unique | `EventSource` ne porte pas d'en-tête `Authorization` ; le ticket évite d'exposer la clé API dans l'URL et se périme en 60 s |
| Clés applicatives hachées | Le préfixe sert à retrouver la clé et le hachage à vérifier le jeton fourni. |
| Quota en base (`usage`) + débit en mémoire | le quota mensuel doit survivre au redémarrage ; le débit minute est éphémère par nature |
| Webhooks signés HMAC-SHA256 `t.v1` | Authentification du corps brut et de l’horodatage. Le récepteur déduplique les événements. |
| Isolation par `key_id` | une clé ne lit jamais l'écho d'une autre ; l'admin voit tout pour l'exploitation |
| Champs JSON stockés en TEXT | pas de dépendance JSON1, lecture/écriture explicite, validation en amont |
| Sorties explicites | Webhooks vers les seules destinations HTTPS approuvées. Le module Telegram expose séparément une fonction facultative d’envoi. |

## Flux d'une notification

1. Une requête de création ou d’ingestion est validée. Une transaction SQLite associe vérification du rejeu et du quota, insertion, comptage et inscription des livraisons admissibles.
2. Après validation de la transaction, le serveur émet l’événement SSE. Le client met à jour la liste et signale la notification en laissant le panneau fermé.
3. La file SQLite traite les webhooks séparément. Chaque livraison garde son identifiant et son corps entre les tentatives. Consulter les [conditions de reprise](OPERATIONS.md#livraisons-en-attente).
4. L’ouverture du détail peut marquer la notification comme lue si la clé permet l’écriture. La déconnexion vide les vues et la clé de la page.

## Modèle de données

```
admin_audit(id, action, key_id, request_id UNIQUE, before_value, after_value, created_at)
api_key_grace(key_id PRIMARY KEY, prefix, hash, valid_until)
api_keys(id, name, prefix UNIQUE, hash, plan, scopes JSON, status, created_at, last_used_at, revoked_at, muted_until)
notifications(id, key_id, source, title, body, level, priority, deep_link, tags JSON, data JSON,
              created_at, read_at, dismissed_at, expires_at, idempotency_key)
  INDEX (key_id, created_at DESC) ; UNIQUE (key_id, idempotency_key) WHERE idempotency_key IS NOT NULL
usage(key_id, period 'YYYY-MM', count)
webhooks(id, key_id, url, secret, events JSON, description, active, created_at)
webhook_outbox(delivery_id, webhook_id, notification_id, event, payload, attempt, log_id, due_ms)
webhook_dead_letters(delivery_id, webhook_id, notification_id, event, payload, attempt, log_id, reason, parked_at)
webhook_deliveries(id, webhook_id, notification_id, event, status, attempt, response_code, error, created_at)
```

Les reçus et les livraisons en attente ou en échec disparaissent à la [purge de la notification](OPERATIONS.md#rétention). Les agrégats mensuels et le journal administratif restent séparés.

## Identité et autorisation

- `resolveIdentity(token)` : clé admin (comparaison temps constant) → identité admin (plan premium, scope `*`) ; sinon clé API par préfixe + SHA-256.
- Une instance serveur par base. Le service relit les droits et le plan à la création. Il réserve le quota et inscrit la livraison dans la même transaction SQLite que la notification.
- `checkRate` : fenêtre fixe de 60 s par identité, limite = `rate_per_minute` du plan.
- Le quota est compté par mois UTC. Sans `notify:read`, la clé applicative reçoit 403 sur `/v1/usage`. `/v1/me` omet `usage`. Les en-têtes `X-Quota-*` et les détails de consommation des erreurs 402 sont absents.

## Sécurité

- Aucune clé en clair dans le dépôt ni dans les logs ; `data/` est ignoré par git.
- Pour les [webhooks sortants](OPERATIONS.md#destinations-des-webhooks), la liste des destinations est vide par défaut. La résolution publique est contrôlée à chaque tentative et la connexion utilise l’adresse validée. Les redirections sont refusées.
- CSP stricte sur `/` et `/docs` : aucun script inline, aucun style inline (`public/whisper.js` est un module externe).
- CORS : même origine toujours ; origines tierces sur liste explicite.
- Le serveur écoute sur `127.0.0.1` par défaut ; pour une exposition réseau, placer derrière un reverse proxy TLS avec authentification.

## Extensibilité FORGE AWEN

Un adapter est un dossier avec `module.json` et un module ESM exportant `normalize(payload)`. Un chatbot exporte `handleMessage(message, ctx)`. Le chargeur refuse tout chemin hors `modules/`, tout kind inconnu, toute entrée absente. Voir [MODULES_FORGE_AWEN.md](MODULES_FORGE_AWEN.md).
