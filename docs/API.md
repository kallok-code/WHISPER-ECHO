# API WHISPER-ECHO v1 · 1.2.0-rc.5

Le serveur standard `node src/cli.mjs` écoute par défaut sur `http://127.0.0.1:8788`. Consulte `/docs` pour le guide dans le navigateur et `GET /openapi.json` pour le contrat OpenAPI 3.1 de cette instance. Les réponses JSON portent `X-Request-Id` et `X-Whisper-Version`.

**Depuis 1.1.2**, prépare la [migration](MIGRATIONS.md) avant d’ouvrir une base existante. Vérifie la lecture des compteurs, le format des [rejeux](#rejeu) et les [destinations HTTPS autorisées](OPERATIONS.md#destinations-des-webhooks).

## Premier aller-retour avec PowerShell

Utilise un dossier privé de test et la configuration par défaut. Lance `node src/cli.mjs` à la racine du dépôt, puis ouvre une autre fenêtre PowerShell dans ce dossier. Ce scénario crée une clé et un message réels dans la base de test. Il affiche uniquement le titre du message relu.

```powershell
$base = 'http://127.0.0.1:8788'
$post = @{ Method = 'Post'; ContentType = 'application/json' }
$admin = @{ Authorization = 'Bearer ' + (Get-Content -Raw ./data/admin.key).Trim() }
$spec = '{"name":"essai-local","scopes":["notify:write","notify:read"]}'
$key = Invoke-RestMethod @post -Uri "$base/v1/admin/keys" -Headers $admin -Body $spec
$app = @{ Authorization = 'Bearer ' + $key.token }
$body = '{"title":"Essai local"}'
$msg = Invoke-RestMethod @post -Uri "$base/v1/notifications" -Headers $app -Body $body
(Invoke-RestMethod -Uri "$base/v1/notifications/$($msg.id)" -Headers $app).title
```

Après avoir lu `Essai local`, révoque uniquement la clé de cet essai depuis la même fenêtre. La révocation conserve le message jusqu’à son expiration.

```powershell
Invoke-RestMethod @post -Uri "$base/v1/admin/keys/$($key.key.id)/revoke" -Headers $admin -Body '{}' | Out-Null
Remove-Variable admin, app, key, msg, spec, body, post, base
```

## Association du pilote Windows

Le [pilote](PILOTE.md) utilise un profil distinct et le port temporaire affiché dans sa console. Seul ce mode active `POST /v1/pilot/pair`. La page locale transmet le champ `code` sous forme de chaîne de huit chiffres dans un corps JSON avec l’origine exacte du pilote. Le code expire après deux minutes, après utilisation ou après cinq essais infructueux.

La réponse `200` fournit `token` à l’onglet. Les erreurs possibles comprennent `401 pair_invalid`, `403 local_only` et `410 pair_expired`. **N** puis Entrée dans la console émet un nouveau code. Une nouvelle association réussie remplace l’accès précédent à la même boîte. Ne consigne ni le code ni le jeton dans un journal.

## Authentification

Transmets la clé avec `Authorization: Bearer <clé>` ou `X-API-Key: <clé>`.

| Type de clé | Format | Droits |
| --- | --- | --- |
| Clé API | `wsk_<10 hex>.<secret>` | Portées accordées à l’émission, dans les limites du plan |
| Clé admin | `wadm_<secret>` | Tous les droits, y compris `/v1/admin/*` et la lecture de toutes les notifications |

Le serveur conserve une empreinte SHA-256 et le préfixe de chaque clé applicative. La réponse d’émission fournit le jeton une seule fois. Après `POST /v1/admin/keys/{id}/revoke`, une nouvelle authentification avec cette clé renvoie `401 key_revoked`. Voir les [limites des sessions et du stockage](SECURITY.md).

Les refus d’authentification possibles sont `401 missing_key`, `401 invalid_key`, `401 key_revoked` (en-tête `WWW-Authenticate: Bearer`).

### Portées des clés applicatives

Indique explicitement `scopes` à la création. Sans ce champ, la clé reçoit toutes les portées applicatives. La boîte et le compteur sont propres à la clé. L’émission d’une nouvelle identité ouvre une autre boîte. La rotation conserve la boîte existante.

| Opération | Portées nécessaires |
| --- | --- |
| Identité et plan | Toute clé active |
| Consommation mensuelle | `notify:read` ou administration |
| Liste, détail et statistiques | `notify:read` |
| Création et ingestion | `notify:write` |
| Modification, rejet ou lecture groupée | `notify:read` et `notify:write` |
| Émission du ticket SSE | `notify:read` et `stream` |
| Commandes du chat | `chat`, avec `notify:read` pour consulter, `notify:write` pour créer et les deux pour marquer comme lu |
| Gestion des webhooks | `webhooks:write`, avec un plan admissible pour la création |

Utilise une seule instance par base. La révocation invalide les tickets en attente et ferme les flux de la clé dans cette instance. Fermer le panneau ne révoque aucune clé.

## État du serveur et du compte

- `GET /health` indique la version et l’état du processus. `GET /ready` vérifie la base et expose `modules` et `module_names`. Le [registre](../modules/registry.json) décrit les modules livrés. Le pont Windows reste indépendant.
- `GET /openapi.json` présente le contrat OpenAPI 3.1 généré à partir des plans et des adaptateurs déclarés. L’ajout d’un adaptateur nécessite un manifeste valide et une nouvelle instance du service.
- `GET /v1/plans` affiche le catalogue public. `GET /v1/me` conserve l’identité et le plan pour toute clé active. Sans `notify:read`, la réponse omet `usage` et `GET /v1/usage` renvoie `403 forbidden_scope`. L’administration conserve la lecture.

## Format d’erreur

Le champ facultatif `error.details` contient soit un objet, notamment `{ "field": "body" }` pour une erreur d’adaptateur, soit une liste de paires `field` et `issue` pour une erreur de validation.

```json
{ "error": { "code": "validation_error", "message": "Requête invalide", "request_id": "…", "details": [{ "field": "title", "issue": "titre requis" }] } }
```

| Statut | Codes |
| --- | --- |
| 400 | `bad_request`, `invalid_json` |
| 401 | `missing_key`, `invalid_key`, `key_revoked`, `invalid_ticket`, `invalid_telegram_secret` |
| 403 | `admin_required`, `forbidden_scope`, `plan_feature_locked`, `key_rotated`, `cors_denied` |
| 404 | `not_found`, `unknown_adapter` |
| 405 | `method_not_allowed` |
| 409 | `key_revoked` lors de la rotation d’une clé révoquée |
| 413 | `payload_too_large` |
| 415 | `unsupported_media_type` |
| 422 | `validation_error`, `adapter_error` |
| 429 | `rate_limited` (+ `Retry-After`) |
| 402 | `quota_exceeded` avec détails de consommation uniquement si la lecture est autorisée |
| 503 | `telegram_not_configured`, `telegram_key_invalid`, `telegram_key_scope`, `module_unavailable` |

## En-têtes de contrat

Les appels avec clé indiquent le débit dans `X-RateLimit-Limit`, `X-RateLimit-Remaining` et `X-RateLimit-Reset` (secondes Unix).
Avec `notify:read`, les compteurs mensuels sont indiqués par `X-Quota-Limit`, `X-Quota-Used`, `X-Quota-Remaining` et `X-Quota-Reset`. Une clé applicative sans lecture ne reçoit aucun en-tête `X-Quota-*`, même sur une écriture, un rejeu ou une erreur. `X-RateLimit-*` reste distinct. L’administration reçoit `X-Quota-Unlimited: 1`.

## Notifications

### POST /v1/notifications

Voici un exemple de création.

```json
{
  "title": "Audit terminé",
  "body": "Vérification terminée.",
  "source": "hermes",
  "level": "success",
  "priority": 6,
  "deep_link": "https://example.org/rapport",
  "tags": ["audit"],
  "data": { "projet": "atelier-démo" }
}
```

| Champ | Règle |
| --- | --- |
| `title` | requis, ≤ 120 car. |
| `body` | ≤ 4 000 car. |
| `source` | `^[a-z][a-z0-9_-]{0,31}$`, défaut `api` |
| `level` | `info` · `success` · `warning` · `critical` |
| `priority` | entier 1..9, défaut 5 |
| `deep_link` | http(s) uniquement, ≤ 2 048 car. |
| `tags` | ≤ `max_tags` du plan (5 free → 50 premium), tag ≤ 32 car. |
| `data` | objet JSON ≤ 16 Ko |
| `expires_at` | futur, ≤ `retention_days` du plan, rétention par défaut |

### Rejeu

L’en-tête facultatif `Idempotency-Key` accepte au plus 100 caractères. Le producteur doit construire une valeur stable et unique pour chaque événement, par exemple `hermes:atelier:17` et `cline:atelier:17`. La clé applicative et cet en-tête déterminent ensemble le rejeu tant que la notification n’a pas expiré. Après expiration, la même valeur peut créer une nouvelle notification et consommer du quota. La source et la route ne participent pas séparément à cette comparaison.

La création directe et l’ingestion utilisent les mêmes réponses.

| Cas | Réponse |
| --- | --- |
| Création | `201`, en-tête `Location` et notification complète, même en écriture seule |
| Rejeu avec `notify:read` ou clé admin | `200` et notification existante |
| Rejeu en écriture seule | `200` et uniquement `{"id":"…"}` |

Un rejeu valide renvoie `Idempotent-Replayed: true` sans nouvelle consommation mensuelle. Un corps différent ne remplace pas le premier. Réserve la même valeur au même événement.

Une création au-delà du plafond mensuel UTC renvoie `402 quota_exceeded`. Le rejet et la [purge](OPERATIONS.md#rétention) conservent la consommation déjà comptée.

### GET /v1/notifications

La liste accepte `limit` (1..100, défaut 50), `cursor` (valeur opaque `next_cursor`), `source`, `level`, `unread=1|true`, `since` (date ISO). La réponse suit le format `{ "items": [...], "next_cursor": "…|null", "count": n }`. Les échos rejetés ou expirés sont exclus. La liste est filtrée par clé applicative. La clé administrateur voit l’ensemble.

### GET /v1/notifications/{id} · PATCH · DELETE

`PATCH` accepte `{ "read": true|false }` et/ou `{ "dismissed": true|false }`. `DELETE` = rejet doux (`dismissed_at`). Un identifiant d'une autre clé rend `404` (pas de fuite d'existence).
`POST /v1/notifications/read-all` → `{ "updated": n }`.

### GET /v1/stats

`{ total, unread, last_at, by_source: [{source,count}], by_level: [{level,count}] }`.

## Flux SSE

1. `POST /v1/stream/ticket` (portées `stream` et `notify:read`, tout plan) → `201 { ticket, expires_at, ttl_s: 60 }`.
2. `GET /v1/stream?ticket=…` → `text/event-stream`. Le ticket est à **usage unique** et expire après 60 s. Seul le ticket figure dans l’URL du flux. Le serveur contrôle à nouveau la validité de la clé et ses deux portées à l’utilisation du ticket.

Le flux publie `ready`, `notification`, `notification.updated` et `notifications.read_all`. Une création prend la forme `event: notification\nid: <id>\ndata: <objet>\n\n`. Un commentaire `: ping` est envoyé toutes les 15 s. La clé admin reçoit tous les échos. Un client reconnecte en redemandant un ticket (`curl -N` pour tester).

```sh
TICKET=$(curl -sS -X POST http://127.0.0.1:8788/v1/stream/ticket -H "Authorization: Bearer $WHISPER_KEY" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).ticket')
curl -N "http://127.0.0.1:8788/v1/stream?ticket=$TICKET"
```

### Reconnexion du panneau web

Le panneau utilise une clé applicative en mémoire, limitée à la page courante. Une déconnexion annule les requêtes en attente et le flux. La fermeture du panneau seule conserve la connexion. Il demande un ticket neuf, ouvre le flux, puis relit la liste après `ready`, par pages de 100 jusqu’à épuisement du curseur. Pendant cette lecture, il conserve les événements en mémoire et les applique dans l’ordre à une copie indexée par identifiant. Les éléments rejetés disparaissent. Les réponses d’une connexion remplacée sont écartées.

En cas d’interruption temporaire, les essais sont espacés progressivement en tenant compte de `Retry-After`. Un refus HTTP permanent lors des appels JSON peut nécessiter une nouvelle clé. La reprise reconstruit la liste encore disponible. Les événements expirés ou purgés ne sont pas récupérables par ce mécanisme. Évite de journaliser l’URL du ticket.

## Ingestion (adaptateurs FORGE AWEN)

`POST /v1/ingest/{adapter}` — authentification requise, scope `notify:write`, `Idempotency-Key` honoré.

| Adaptateur | Payload | Normalisation |
| --- | --- | --- |
| `hermes` | `{ title?, message/body/text/content/summary, level?, tags?, data?, deep_link? }` | source `hermes`, titre défaut `Hermes` |
| `cline` | `{ title?, message/task/content/text/result, type?, level?, task_id?, tool? }` | source `cline`, niveau déduit de `type` (`error`→critical, `warn`→warning…) |
| `gps` | `{ lat, lon, accuracy_m?, event?: position, arrival, departure, geofence, sos, label?, speed_kmh?, heading? }` | titre `GPS · <libellé ou événement>`, corps coordonnées ± précision, `sos` = critical/priorité 9 |
| `telegram` | objet `Update` (message, edited_message, channel_post, callback_query) | titre `Telegram · <expéditeur>`, `data` conserve `update_id`, `chat_id`, `message_id`, `from_id` |

Une erreur d’adaptateur produit `422 adapter_error` avec `details.field`. Un adaptateur inconnu produit `404 unknown_adapter`.

Le [raccordement quotidien du pilote](QUOTIDIEN.md) passe par une file SQLite locale dédiée. Il transfère des phases et des identifiants pseudonymes, sans texte de conversation ni clé à saisir dans Hermes. Un client qui appelle directement `/v1/ingest/hermes` choisit son contenu et peut envoyer du texte.

L’[extension Hermes](../integrations/hermes/whisper-echo/) utilise `data.task_id`, `data.seq` et `data.phase`. Le [pont vers la fenêtre locale](../modules/popup-awen-echo/README.md) consulte `GET /v1/notifications?source=hermes&limit=100`. Il peut filtrer par tâche dans cette page. Une phase de tour ne donne aucun pourcentage. Pour les anciens messages sans `task_id`, le pont peut lire `data.pct` entre 0 et 100 et les champs facultatifs `etapes_faites` et `etapes_total`.

## Chatbot

`POST /v1/chat` (scope `chat`) `{ "message": "/help" }` → `{ "reply": "…", "kind": "command|text", "data"?: {notification} }`.

Le chat accepte `/help`, `/start`, `/status`, `/list [n]`, `/read <id|préfixe>`, `/echo <texte>` et `/stats`. `/echo` crée une notification source `chat` (quota et webhooks s'appliquent).

Privilégie l’identifiant complet fourni par `/list`. En démo, `/read` refuse un préfixe ambigu. En mode serveur, la recherche du chat porte sur les 100 premières notifications visibles et peut retenir le premier préfixe correspondant. Le client de démonstration travaille en mémoire et ne contacte pas l’API.

## Webhooks (plan Pro+)

La création exige une [destination préautorisée](OPERATIONS.md#destinations-des-webhooks) dans `WHISPER_WEBHOOK_TARGETS`. L’exemple suppose que le serveur autorise exactement l’URL indiquée. La liste vide refuse toute destination.

`POST /v1/webhooks` `{ "url": "https://example.org/rapport", "events": ["notification.created"], "description": "…" }` → `201 { id, url, events, secret, … }` (secret `whsec_…` révélé une seule fois). `GET /v1/webhooks` ne renvoie jamais le secret. `DELETE /v1/webhooks/{id}`.

### Livraison et dédoublonnage

Le corps JSON envoyé par `POST` contient `id`, `event`, `created_at` et `notification`. Les événements disponibles sont `notification.created`, `notification.read` et `notification.dismissed`. Les en-têtes sont `X-Whisper-Event`, `X-Whisper-Delivery` et `X-Whisper-Signature`. Une lecture groupée ne produit pas une livraison par ligne.

La notification et sa livraison sont inscrites dans la même transaction SQLite. Le délai maximal par appel est de 4 s. Le serveur limite chaque cycle à `WHISPER_WEBHOOK_ATTEMPTS` tentatives, deux par défaut. Une livraison épuisée ou refusée par la politique de destination reste en échec jusqu’à une [reprise locale explicite](OPERATIONS.md#reprise-manuelle) ou sa purge.

Le destinataire vérifie la signature sur le corps brut et l’horodatage, puis utilise l’identifiant signé `id` pour dédupliquer l’effet dans son propre stockage. `X-Whisper-Delivery` reste stable entre les tentatives d’une livraison. Répondre en 2xx après enregistrement durable, y compris pour un événement déjà traité. Un doublon reste possible si le premier accusé de réception se perd.

Exemple de vérification avec Node.js, pour un corps JSON UTF-8 brut et une tolérance de cinq minutes.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'
const [, t, v1] = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(sig) ?? []
const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
const ok = Boolean(v1) && Math.abs(Date.now() / 1000 - Number(t)) < 300 &&
  timingSafeEqual(Buffer.from(v1, 'hex'), Buffer.from(expected, 'hex'))
```

## Hook Telegram

`POST /v1/hooks/telegram` — pas de Bearer. Requiert `X-Telegram-Bot-Api-Secret-Token` égal à `WHISPER_TELEGRAM_SECRET` (comparaison temps constant). La notification appartient à la clé `WHISPER_TELEGRAM_KEY` (scope `notify:write`). Déduplication par `update_id` (`Idempotency-Key: tg:<update_id>`). Un update non géré répond `200 { ok: true, ignored: true }` pour éviter les rejeux Telegram. Sans configuration, le serveur répond `503 telegram_not_configured`.

Le serveur applique avant l’authentification une fenêtre fixe de 60 secondes en mémoire. Il accepte au plus 120 requêtes par adresse de connexion, 600 par instance et 256 adresses distinctes par fenêtre. Le dépassement renvoie `429` avec `Retry-After`. Le serveur utilise l’adresse de la socket TCP et ignore `X-Forwarded-For`. Les clients d’un même proxy partagent donc son compteur. Une requête admise consomme une place même si le secret est incorrect. Une fois authentifiée, elle consomme aussi le débit de la clé partagé avec l’API. Seule une nouvelle notification consomme le quota mensuel.

## Admin

`GET /v1/admin/keys` → `{ keys: [...] }` (jamais de hash/token). `POST /v1/admin/keys` `{ name, plan?, scopes? }` → `201 { token, key }`. `POST /v1/admin/keys/{id}/revoke`. `POST /v1/admin/keys/{id}/plan` `{ "plan": "business" }` (changement de plan sans paiement intégré). Une clé applicative reçoit `403 admin_required`.

`POST /v1/admin/keys/{id}/rotate` avec `{}` ou `{"grace_seconds":30}` remplace le secret sur la même identité. La [rotation](ROTATION.md) conserve les données et le quota. L’ancien secret en grâce ne peut plus demander de ticket SSE (`403 key_rotated`). Une clé révoquée ne peut plus être renouvelée (`409 key_revoked`).

Les changements de clés alimentent le [journal administratif SQLite](OPERATIONS.md#journal-administratif). Aucune route HTTP ne donne accès à ce journal.

## Sécurité

Les réponses portent `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` et `Permissions-Policy`. Les pages HTML utilisent une CSP stricte. Le serveur standard autorise la même origine et celles déclarées dans `WHISPER_CORS_ORIGINS`. Le corps JSON est limité à 64 Ko, ou à 128 Ko pour le récepteur Telegram. Le serveur écoute sur `127.0.0.1` par défaut.
