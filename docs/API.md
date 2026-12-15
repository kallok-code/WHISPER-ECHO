# API WHISPER-ECHO v1

Base locale : `http://127.0.0.1:8788`. OpenAPI 3.1 : `GET /openapi.json`.
Toutes les réponses JSON portent `X-Request-Id` et `X-Whisper-Version`.

## Authentification

Deux en-têtes acceptés : `Authorization: Bearer <clé>` ou `X-API-Key: <clé>`.

| Type de clé | Format | Droits |
| --- | --- | --- |
| Clé API | `wsk_<10 hex>.<secret>` | Scopes émis : `notify:write`, `notify:read`, `stream`, `chat`, `webhooks:write` ; bornée par le plan |
| Clé admin | `wadm_<secret>` | Tous les droits + `/v1/admin/*` ; voit toutes les notifications |

Stockage : la clé n'est montrée qu'à l'émission ; seule l'empreinte SHA-256 et un préfixe de 10 caractères sont conservés. Révocation : `POST /v1/admin/keys/{id}/revoke` → `401 key_revoked`.

Erreurs d'authentification : `401 missing_key`, `401 invalid_key`, `401 key_revoked` (en-tête `WWW-Authenticate: Bearer`).

## Format d'erreur

```json
{ "error": { "code": "validation_error", "message": "Requête invalide", "request_id": "…", "details": [{ "field": "title", "issue": "titre requis" }] } }
```

| Statut | Codes |
| --- | --- |
| 400 | `bad_request`, `invalid_json` |
| 401 | `missing_key`, `invalid_key`, `key_revoked`, `invalid_ticket`, `invalid_telegram_secret` |
| 403 | `admin_required`, `forbidden_scope`, `plan_feature_locked`, `cors_denied` |
| 404 | `not_found`, `unknown_adapter` |
| 405 | `method_not_allowed` |
| 413 | `payload_too_large` |
| 415 | `unsupported_media_type` |
| 422 | `validation_error`, `adapter_error` |
| 429 | `rate_limited` (+ `Retry-After`) |
| 402 | `quota_exceeded` (détails `plan`, `quota`, `used`, `period`, `upgrade`) |
| 503 | `telegram_not_configured`, `telegram_key_invalid`, `telegram_key_scope`, `module_unavailable` |

## En-têtes de contrat

Sur chaque appel authentifié : `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (epoch s).
Sur les appels qui consomment ou lisent le quota : `X-Quota-Limit`, `X-Quota-Used`, `X-Quota-Remaining`, `X-Quota-Reset` (ISO) ; admin : `X-Quota-Unlimited: 1`.

## Notifications

### POST /v1/notifications

Corps :

```json
{
  "title": "Audit terminé",
  "body": "45 règles intactes.",
  "source": "hermes",
  "level": "success",
  "priority": 6,
  "deep_link": "https://…",
  "tags": ["audit"],
  "data": { "session": "default" },
  "expires_at": "2026-12-21T00:00:00Z"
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
| `expires_at` | futur, ≤ `retention_days` du plan ; défaut = rétention |

`Idempotency-Key: ≤100 car.` est optionnel : un rejeu renvoie `200` avec la même notification et `Idempotent-Replayed: true` (la première création rend `201` + `Location`). Le quota n'est compté qu'une fois.
`402 quota_exceeded` si le compteur mensuel (UTC) du plan est atteint.

### GET /v1/notifications

Paramètres : `limit` (1..100, défaut 50), `cursor` (valeur opaque `next_cursor`), `source`, `level`, `unread=1|true`, `since` (date ISO). Réponse : `{ "items": [...], "next_cursor": "…|null", "count": n }`. Les échos rejetés ou expirés sont exclus. Isolation stricte par clé ; la clé admin voit tout.

### GET /v1/notifications/{id} · PATCH · DELETE

`PATCH` accepte `{ "read": true|false }` et/ou `{ "dismissed": true|false }`. `DELETE` = rejet doux (`dismissed_at`). Un identifiant d'une autre clé rend `404` (pas de fuite d'existence).
`POST /v1/notifications/read-all` → `{ "updated": n }`.

### GET /v1/stats

`{ total, unread, last_at, by_source: [{source,count}], by_level: [{level,count}] }`.

## Flux SSE

1. `POST /v1/stream/ticket` (scope `stream`, tout plan) → `201 { ticket, expires_at, ttl_s: 60 }`.
2. `GET /v1/stream?ticket=…` → `text/event-stream`. Le ticket est à **usage unique** et expire après 60 s ; il ne transite jamais dans une URL de clé API.

Événements : `ready`, `notification`, `notification.updated`, `notifications.read_all`. Format : `event: notification\nid: <id>\ndata: <objet>\n\n` + commentaire `: ping` toutes les 15 s. La clé admin reçoit tous les échos. Un client reconnecte en redemandant un ticket (`curl -N` pour tester).

```sh
TICKET=$(curl -sS -X POST http://127.0.0.1:8788/v1/stream/ticket -H "Authorization: Bearer $WHISPER_KEY" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).ticket')
curl -N "http://127.0.0.1:8788/v1/stream?ticket=$TICKET"
```

## Ingestion (adaptateurs FORGE AWEN)

`POST /v1/ingest/{adapter}` — authentification requise, scope `notify:write`, `Idempotency-Key` honoré.

| Adaptateur | Payload | Normalisation |
| --- | --- | --- |
| `hermes` | `{ title?, message/body/text/content/summary, level?, tags?, data?, deep_link? }` | source `hermes`, titre défaut `Hermes` |
| `cline` | `{ title?, message/task/content/text/result, type?, level?, task_id?, tool? }` | source `cline`, niveau déduit de `type` (`error`→critical, `warn`→warning…) |
| `gps` | `{ lat, lon, accuracy_m?, event?: position|arrival|departure|geofence|sos, label?, speed_kmh?, heading? }` | titre `GPS · <label|événement>`, corps coordonnées ± précision, `sos` = critical/priorité 9 |
| `telegram` | objet `Update` (message, edited_message, channel_post, callback_query) | titre `Telegram · <expéditeur>`, `data` conserve `update_id`, `chat_id`, `message_id`, `from_id` |

Erreur d'adaptateur : `422 adapter_error` avec `details.field`. Adaptateur inconnu : `404 unknown_adapter`.

## Chatbot

`POST /v1/chat` (scope `chat`) `{ "message": "/help" }` → `{ "reply": "…", "kind": "command|text", "data"?: {notification} }`.

Commandes : `/help` `/start` `/status` `/list [n]` `/read <id|préfixe>` `/echo <texte>` `/stats`. `/echo` crée une notification source `chat` (quota et webhooks s'appliquent).

## Webhooks (plan Pro+)

`POST /v1/webhooks` `{ "url": "https://…", "events": ["notification.created"], "description": "…" }` → `201 { id, url, events, secret, … }` (secret `whsec_…` révélé une seule fois). `GET /v1/webhooks` ne renvoie jamais le secret. `DELETE /v1/webhooks/{id}`.

Livraison : `POST` JSON `{ id, event, created_at, notification }` avec en-têtes `X-Whisper-Event`, `X-Whisper-Delivery`, `X-Whisper-Signature: t=<epoch>,v1=<hex>`. Signature = `HMAC-SHA256(secret, t + "." + rawBody)`. 2 tentatives (250 ms d'écart), timeout 4 s, journal `webhook_deliveries`. Vérification Node :

```js
import { createHmac, timingSafeEqual } from 'node:crypto'
const [t, v1] = sig.replace('t=', '').split(',v1=')
const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
const ok = Math.abs(Date.now() / 1000 - Number(t)) < 300 &&
  timingSafeEqual(Buffer.from(v1, 'hex'), Buffer.from(expected, 'hex'))
```

## Hook Telegram

`POST /v1/hooks/telegram` — pas de Bearer. Requiert `X-Telegram-Bot-Api-Secret-Token` égal à `WHISPER_TELEGRAM_SECRET` (comparaison temps constant). La notification appartient à la clé `WHISPER_TELEGRAM_KEY` (scope `notify:write`). Déduplication par `update_id` (`Idempotency-Key: tg:<update_id>`). Un update non géré répond `200 { ok: true, ignored: true }` pour éviter les rejeux Telegram. Non configuré : `503 telegram_not_configured`.

## Admin

`GET /v1/admin/keys` → `{ keys: [...] }` (jamais de hash/token). `POST /v1/admin/keys` `{ name, plan?, scopes? }` → `201 { token, key }`. `POST /v1/admin/keys/{id}/revoke`. `POST /v1/admin/keys/{id}/plan` `{ "plan": "business" }` (upgrade marché sans paiement intégré). Toute clé non admin : `403 admin_required`.

## Sécurité

En-têtes : `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (géoloc/micro/caméra/paiement coupés), CSP stricte sur les pages HTML. CORS : même origine + `WHISPER_CORS_ORIGINS`. Corps JSON ≤ 64 Ko (hooks Telegram 128 Ko). Le serveur écoute sur `127.0.0.1` par défaut.
