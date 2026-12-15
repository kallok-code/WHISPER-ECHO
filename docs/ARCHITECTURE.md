# Architecture — WHISPER-ECHO

## Vue d'ensemble

```
        Sources                                           Surface
  Hermes ─┐                                          ┌─ / (web, SSE)
  Cline  ─┼─ HTTP /v1/ingest/:adapter ─┐             ├─ webhooks signés
  GPS    ─┼─ POST /v1/notifications ────┼─ core ─────┤
  Telegram ─ /v1/hooks/telegram ───────┘  (SQLite)   └─ /v1/chat
  Chatbot ─ /v1/chat ──────────────────────┘               │
                                                    samples/whisper-design-sample.html
```

- **Un processus Node 24**, zéro dépendance npm (`node:http`, `node:sqlite`, `node:crypto`).
- **`src/core.mjs`** — cœur métier : clés/profils de plan, quotas, limitation de débit, notifications, bus SSE (tickets + abonnés), webhooks, chat. Testable sans HTTP.
- **`src/server.mjs`** — routeur HTTP, authentification, en-têtes de sécurité/CORS, statique, hook Telegram, flux SSE, gestion d'erreurs normalisée.
- **`src/store.mjs`** — SQLite en mode WAL (`data/whisper.db`) : `api_keys`, `notifications`, `usage`, `webhooks`, `webhook_deliveries`.
- **`src/validate.mjs`** — validation stricte des entrées (listes d'erreurs par champ, 422).
- **`src/security.mjs`** — génération de clés `wsk_…`/`wadm_…`, SHA-256, comparaison à temps constant, HMAC webhooks.
- **`src/plans.mjs`** — chargement du catalogue `config/plans.json` et validation des plans.
- **`src/modules.mjs`** — chargeur **FORGE AWEN** : lit `modules/registry.json`, valide chaque `module.json`, n'importe que des entrées contenues dans le dossier `modules/`.
- **`src/openapi.mjs`** — spécification OpenAPI 3.1 générée depuis les plans.
- **`public/`** — interface : `index.html`, `whisper.css` (design system), `whisper.js` (SSE, sonar, panneau, chat, mode échantillon).
- **`samples/`** — échantillon autonome généré + captures de validation.
- **`scripts/`** — `cli` (démarrage), `build_sample`, `seed_demo`, `check`.

## Décisions et raisons

| Décision | Raison |
| --- | --- |
| SQLite `node:sqlite`, pas de serveur DB | local-first, un seul fichier, WAL, sauvegarde triviale ; Node 24 l'inclut |
| Zéro dépendance npm | surface d'attaque réduite, installation immédiate, pas de lockfile à maintenir |
| Ticket SSE à usage unique | `EventSource` ne porte pas d'en-tête `Authorization` ; le ticket évite d'exposer la clé API dans l'URL et se périme en 60 s |
| Clés hachées SHA-256 + préfixe | lookup O(1) par préfixe, la base ne permet pas de réutiliser une clé volée |
| Quota en base (`usage`) + débit en mémoire | le quota mensuel doit survivre au redémarrage ; le débit minute est éphémère par nature |
| Webhooks signés HMAC-SHA256 `t.v1` | standard compatible Stripe-like : horodatage anti-rejeu + corps authentifié |
| Isolation par `key_id` | une clé ne lit jamais l'écho d'une autre ; l'admin voit tout pour l'exploitation |
| Champs JSON stockés en TEXT | pas de dépendance JSON1, lecture/écriture explicite, validation en amont |
| Le serveur ne fait aucun appel sortant | sauf webhooks déclarés par le client et `sendMessage` Telegram appelé par le module, sur décision explicite |

## Flux d'une notification

1. `POST /v1/notifications` (ou `/v1/ingest/:adapter`) → validation → quota → transaction SQLite (insert + incrément `usage`).
2. Émission SSE `notification` vers les abonnés de la clé (et les administrateurs).
3. Webhooks `notification.created` livrés en arrière-plan (signature, 2 tentatives, journalisés).
4. Le navigateur : `handleIncoming` → maj liste → `triggerEcho(level)` (sonar) → après le flash `syncIndicators()` (bouton néon discret) → **rien ne s'ouvre**.
5. Clic sur le bouton néon ou la bulle → `openPanel()` → liste → clic ligne → `openDetail()` → `PATCH read`. Échap / clic extérieur / × → fermeture.

## Modèle de données

```
api_keys(id, name, prefix UNIQUE, hash, plan, scopes JSON, status, created_at, last_used_at, revoked_at, muted_until)
notifications(id, key_id, source, title, body, level, priority, deep_link, tags JSON, data JSON,
              created_at, read_at, dismissed_at, expires_at, idempotency_key)
  INDEX (key_id, created_at DESC) ; UNIQUE (key_id, idempotency_key) WHERE idempotency_key IS NOT NULL
usage(key_id, period 'YYYY-MM', count)
webhooks(id, key_id, url, secret, events JSON, description, active, created_at)
webhook_deliveries(id, webhook_id, notification_id, event, status, attempt, response_code, error, created_at)
```

## Identité et autorisation

- `resolveIdentity(token)` : clé admin (comparaison temps constant) → identité admin (plan premium, scope `*`) ; sinon clé API par préfixe + SHA-256.
- Le plan est lu à chaque requête sur la ligne de clé : un changement de plan prend effet immédiatement.
- `checkRate` : fenêtre fixe de 60 s par identité, limite = `rate_per_minute` du plan.
- `usageFor` : mois UTC, `reset_at` = 1er du mois suivant.

## Sécurité

- Aucune clé en clair dans le dépôt ni dans les logs ; `data/` est ignoré par git.
- Validation en liste blanche, URL `deep_link` limitées à http(s), webhooks https (http seulement localhost), redirection refusée sur les webhooks.
- CSP stricte sur `/` et `/docs` : aucun script inline, aucun style inline (`public/whisper.js` est une module externe).
- CORS : même origine toujours ; origines tierces sur liste explicite.
- Le serveur écoute sur `127.0.0.1` par défaut ; pour une exposition réseau, placer derrière un reverse proxy TLS avec authentification.

## Extensibilité FORGE AWEN

Un adapter est un dossier avec `module.json` et un module ESM exportant `normalize(payload)`. Un chatbot exporte `handleMessage(message, ctx)`. Le chargeur refuse tout chemin hors `modules/`, tout kind inconnu, toute entrée absente. Voir [MODULES_FORGE_AWEN.md](MODULES_FORGE_AWEN.md).
