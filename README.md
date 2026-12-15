# WHISPER·ECHO

**L'écho discret de Libellule ECO.** Un front indépendant pour les notifications : Hermes → toi, Cline → toi, GPS → toi, Telegram → toi.
Une notification arrive : un **flash sonar bleu néon** traverse l'écran, puis un **bouton néon discret** apparaît en bas à droite. Rien ne s'ouvre avant ton clic. Au clic, un **brouillard de verre (glassmorphism)** montre les détails.
API marché **premium** (plans, quotas, SSE, webhooks signés, OpenAPI 3.1), modules **FORGE AWEN**, zéro dépendance npm, Node ≥ 24.

> **Indépendant** : ce dépôt est une version autonome, il ne charge ni ne modifie `FRONTEND-DESIGN_Awen`. Un pont vers l'ancienne interface reste possible par webhook ou SSE.

![Écho flash sonar](samples/screenshots/02-echo-flash-sonar.png)

## Échantillon de design à valider

Ouvre **`samples/whisper-design-sample.html`** (un seul fichier, aucune installation) ou lance le serveur et ouvre `http://127.0.0.1:8788/`.

| Bouton d'échantillon | Effet |
| --- | --- |
| Écho flash | Joue le sonar bleu néon puis fait apparaître le bouton néon discret |
| Ouvrir | Ouvre le panneau de verre (détails) |
| Chat | Ouvre le chatbot façon Telegram |
| Réinitialiser | Recharge l'état de repos |

Captures : `samples/screenshots/01-repos.png`, `02-echo-flash-sonar.png`, `03-bouton-neon-discret.png`, `04-panneau-verre-details.png`, `05-chat-telegram.png` (+ `06-live-api-beacon.png`, preuve live API → SSE).
États URL : `?state=idle|flash|beacon|open|chat`. Détail du langage visuel : [docs/DESIGN_WHISPER.md](docs/DESIGN_WHISPER.md). Preuves et limites : [docs/QUALITY.md](docs/QUALITY.md).

## Démarrage

```sh
# Node.js 24+ requis. Aucune dépendance.
node src/cli.mjs
# → {"service":"whisper-echo","version":"1.0.0","url":"http://127.0.0.1:8788", ...}
```

Au premier démarrage, une clé admin est écrite dans `data/admin.key` (ou utilise `WHISPER_ADMIN_KEY`). Émets tes clés :

```sh
ADMIN=$(cat data/admin.key)
curl -sS -X POST http://127.0.0.1:8788/v1/admin/keys \
  -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  -d '{"name":"hermes","plan":"pro"}'
# → { "token": "wsk_…", "key": {...} }   (token révélé une seule fois)
```

Puis dans l'interface, clique le bouton flottant et colle la clé `wsk_…` dans « Connecter ». Le flux SSE s'ouvre, un écho créé par API déclenche le sonar.

```sh
# Créer un écho
export WHISPER_KEY="wsk_…"
curl -sS -X POST http://127.0.0.1:8788/v1/notifications \
  -H "Authorization: Bearer $WHISPER_KEY" -H 'content-type: application/json' \
  -d '{"title":"Audit terminé","body":"45 règles intactes.","source":"hermes","level":"success"}'

# Ingestion par modules
curl -sS -X POST http://127.0.0.1:8788/v1/ingest/gps \
  -H "Authorization: Bearer $WHISPER_KEY" -H 'content-type: application/json' \
  -d '{"lat":46.9063,"lon":-70.906,"event":"arrival","label":"Bureau"}'

curl -sS -X POST http://127.0.0.1:8788/v1/ingest/hermes \
  -H "Authorization: Bearer $WHISPER_KEY" -H 'content-type: application/json' \
  -d '{"title":"Hermes","message":"Rapport prêt.","level":"info"}'

curl -sS -X POST http://127.0.0.1:8788/v1/chat \
  -H "Authorization: Bearer $WHISPER_KEY" -H 'content-type: application/json' \
  -d '{"message":"/echo Bonjour"}'
```

Démo avec échos préremplis : `node scripts/seed_demo.mjs` (écrit dans `data/whisper.db`, jamais commité).

## Ce que fait le produit

1. **Écho flash** — à chaque notification reçue en SSE : 3 anneaux concentriques bleu néon partent du bouton en bas à droite + une lavasse lumineuse à l'écran. Couleur selon le niveau (`info` bleu, `success` menthe, `warning` ambre, `critical` rouge). Non bloquant (`pointer-events:none`), annulé automatiquement.
2. **Bouton néon discret** — n'apparaît qu'après le flash ; capsule de verre de 30 px avec un cœur lumineux et le compte des non-lus. Un seul indicateur à la fois (le badge du bouton flottant est réservé au panneau ouvert).
3. **Panneau de verre** — ne s'ouvre **que sur clic** (bouton néon ou bulle flottante). Liste, détail, données JSON, lien profond, « Marquer lu », « Rejeter ». Fermeture : ×, Échap, clic à l'extérieur.
4. **Chat** — onglet « Chat » façon Telegram pour les commandes du bot : `/help`, `/status`, `/list`, `/read <id>`, `/echo <texte>`, `/stats`.

## API marché premium

| Plan | Prix indicatif CAD/mois | Échos/mois | Débit/min | Rétention | Webhooks |
| --- | ---: | ---: | ---: | ---: | --- |
| free · Découverte | 0 | 200 | 30 | 7 j | non |
| pro · Pro | 12 | 5 000 | 120 | 30 j | oui |
| business · Business | 49 | 50 000 | 600 | 90 j | oui |
| premium · Premium | 149 | 500 000 | 3 000 | 365 j | oui |

Catalogue live : `GET /v1/plans`. En-têtes de contrat : `X-RateLimit-*`, `X-Quota-*`, `Retry-After` sur `429`, `402 quota_exceeded` avec détails. Webhooks signés `X-Whisper-Signature: t=…,v1=HMAC-SHA256(secret, t+"."+body)`. Clés hachées en SHA-256, jamais stockées en clair. Détail complet : [docs/API.md](docs/API.md) · [docs/MARKET_API_PREMIUM.md](docs/MARKET_API_PREMIUM.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Surface API (v1)

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/health`, `/ready`, `/openapi.json`, `/docs` | Public |
| GET | `/v1/plans` | Catalogue marché |
| POST/GET | `/v1/notifications` | Créer (idempotence `Idempotency-Key`), lister (curseur, filtres) |
| GET/PATCH/DELETE | `/v1/notifications/{id}` | Détail, lu/rejet, rejet doux |
| POST | `/v1/notifications/read-all` | Tout lu |
| POST | `/v1/stream/ticket` → `GET /v1/stream?ticket=…` | SSE temps réel (ticket usage unique 60 s) |
| POST | `/v1/ingest/{hermes|cline|gps|telegram}` | Adaptateurs FORGE AWEN |
| POST | `/v1/chat` | Chatbot façon Telegram |
| GET/POST/DELETE | `/v1/webhooks` | Webhooks signés (Pro+) |
| POST | `/v1/hooks/telegram` | Webhook Bot API (secret header vérifié) |
| GET/POST | `/v1/admin/keys`, `.../{id}/revoke`, `.../{id}/plan` | Admin : émettre, révoquer, changer de plan |

## Modules FORGE AWEN

`modules/registry.json` (`forge-awen.modules.v1`) déclare des modules autonomes avec `module.json` (nom, version, kind, entry, capacités) :

| Module | Kind | Rôle |
| --- | --- | --- |
| `hermes` | adapter | Message Hermes → notification |
| `cline` | adapter | Tâche/résultat/erreur Cline → notification (niveau déduit du type) |
| `gps` | adapter | Position, arrivée, départ, geofence, SOS → notification |
| `telegram` | adapter | Update Bot API normalisé + `sendMessage` optionnel |
| `telegram-chatbot` | chatbot | Commandes `/help /status /list /read /echo /stats` |

Convention, ajout d'un module : [docs/MODULES_FORGE_AWEN.md](docs/MODULES_FORGE_AWEN.md). Assimilation Telegram (scan + étude + choix) : [docs/ASSIMILATION_TELEGRAM.md](docs/ASSIMILATION_TELEGRAM.md).

## Configuration

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `WHISPER_PORT` | `8788` | Port HTTP (écoute `127.0.0.1` par défaut) |
| `WHISPER_HOST` | `127.0.0.1` | Interface d'écoute (ne pas exposer sans TLS/reverse proxy) |
| `WHISPER_DATA_DIR` | `./data` | Dossier de données (SQLite, clé admin) |
| `WHISPER_DB` | `data/whisper.db` | Base SQLite (WAL) |
| `WHISPER_ADMIN_KEY` | fichier `data/admin.key` | Clé admin `wadm_…` |
| `WHISPER_CORS_ORIGINS` | vide | Origines tierces autorisées (virgules) — même origine toujours acceptée |
| `WHISPER_TELEGRAM_SECRET` | vide | Secret du webhook Telegram (`X-Telegram-Bot-Api-Secret-Token`) |
| `WHISPER_TELEGRAM_KEY` | vide | Clé API `wsk_…` propriétaire des échos Telegram (scope `notify:write`) |

## Tests et vérifications

```sh
npm test          # node --test test/*.test.mjs — 14 tests, 1 fichier par surface
npm run check     # syntaxe, JSON, registre, fichiers requis, aucun secret en dur
npm run sample    # reconstruit samples/whisper-design-sample.html
```

Preuves : [docs/QUALITY.md](docs/QUALITY.md) (ce qui est mesuré, ce qui ne l'est pas).

## Limites connues

- **Aucun paiement réel** : `billing: monthly_manual`, prix indicatifs, changement de plan par l'admin. Pas de Stripe/checkout.
- **Boucle locale par défaut** : pas de TLS intégré ni de multi-tenant dur ; pour Internet, mettre derrière un reverse proxy TLS.
- **Le stockage des clés de navigateur** est `localStorage` (poste local, clé révocable).
- **Pas de push OS natif** (Windows toast) : la surface livrée est web/overlay SSE ; un hôte WPF/WebView2 peut charger `?overlay=1`.
- **Telegram** : webhook entrant implémenté et testé hors réseau ; l'envoi sortant `sendMessage` est fourni comme module (token jamais dans le dépôt), non activé par défaut.
- Le design est un **échantillon à valider par Kevin** ; toute retouche visuelle est une itération sur `public/` + `npm run sample`.

## Licence

MIT — Kevin Thibault, Libellule ECO.
