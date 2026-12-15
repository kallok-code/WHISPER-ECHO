# Qualité — ce qui est prouvé, comment, et les limites

## Vérifications reproductibles

| Commande | Ce qu'elle exécute | Résultat de référence |
| --- | --- | --- |
| `npm test` (`node --test test/*.test.mjs`) | 14 tests : API, auth, cycle de vie, idempotence/validation, CORS, registre FORGE AWEN, adaptateurs, Telegram (normalisation/sendMessage/hook), chatbot, quotas/upgrade, rate limit, webhooks, SSE, admin | 14 pass, 0 fail (≈ 0,6 s sur Node 24.22.3, Windows) |
| `npm run check` | syntaxe `node --check` (src, modules, scripts, tests), JSON, registre FORGE AWEN (5 modules), fichiers requis, recherche de secrets en dur | PASS |
| `npm run sample` | reconstruit `samples/whisper-design-sample.html` (55 133 o) depuis `public/` | PASS |
| Contrôle DOM navigateur (Chromium 1440×900) | échantillon `?state=beacon` : panneau masqué avant clic, clic beacon → panneau visible, `aria-expanded=true` ; `?state=flash` : anneaux `sonar-ring` actifs | PASS |
| Bout en bout API réelle + navigateur (serveur local port 8790) | clé `pro` créée par l'admin ; SSE connecté (`#live-dot` on, plan Pro) ; notification créée par `POST /v1/notifications` → T+0,30 s sonar actif + beacon masqué + panneau masqué ; T+1,05 s beacon visible + panneau masqué + badge masqué ; clic beacon → panneau visible, `aria-expanded=true`, titre affiché ; chat `/echo` → bulle `Écho créé · ntf_…` | PASS |
| Captures | 6 PNG 1440×900 dans `samples/screenshots/` (01–05 échantillon + 06 preuve live) | présentes |

## Matrice couverte par les tests

- **Sécurité** : 401/403/404, clé révoquée, `admin_required`, en-têtes `nosniff`/`DENY`, CSP, CORS même origine vs tierce, clés jamais réexposées, secrets webhooks masqués en liste, validation stricte (11 cas 422), corps non-JSON 415, JSON invalide 400, deep_link `javascript:` refusé.
- **Market** : quota free (2 → 402), upgrade → 201, en-têtes `X-Quota-*` post-écriture, `X-RateLimit-*`, 429 + `Retry-After`, verrou webhook free 403 → create pro, plan invalide 422.
- **Webhooks** : livraison réelle vers un récepteur HTTP local, `X-Whisper-Signature` vérifiée (bon secret, mauvais secret, corps altéré), suppression, URL http externe refusée.
- **SSE** : ticket unique (2e usage 401), mauvais ticket 401, événement `notification` reçu avec la charge utile, `text/event-stream`.
- **Modules** : 5 modules valides ; `hermes`, `cline`, `gps` (SOS priorité 9), erreurs 422 par champ ; `telegram` normalisation + `sendMessage` + hook secret/rejeu/ignoré ; chatbot 8 commandes.
- **Idempotence** : même clé + même `Idempotency-Key` → 201 puis 200 même id, compteur non doublé ; une autre clé avec le même en-tête crée un nouvel écho.
- **Pagination** : curseur stable, filtres `source`, `since`, `unread`, exclusion des rejetés.

## Preuves de conception (échantillon)

- `samples/whisper-design-sample.html` — fichier autonome, 5 états URL (55 133 o).
- `samples/screenshots/01-repos.png` … `05-chat-telegram.png` + `06-live-api-beacon.png` (preuve live).
- Revue d'image externe (itération 1 → 2) : le premier jet avait un sonar invisible en `prefers-reduced-motion` et un double badge « 1 ». Corrigé : fallback halo statique documenté, un seul indicateur à la fois, contraste secondaire relevé, action primaire visible dans le détail, hiérarchie des boutons, `glow-c` derrière le verre.
- Ordre exact vérifié en live : flash (sonar) → 900 ms plus tard beacon → **jamais** d'ouverture automatique ; clic seulement.
- `prefers-reduced-motion: reduce` est respecté (pas d'anneaux animés ; halo statique + lavasse courte).

## Preuve de bout en bout (mesurée, serveur réel)

1. `WHISPER_PORT=8790 node src/cli.mjs` (données en scratch) → `/health` 200, `/ready` `{db:ok, modules:5}`.
2. Clé `pro` émise par `POST /v1/admin/keys` ; l'UI la reçoit, SSE connecté (`#live-dot` on, plan « Pro »).
3. `POST /v1/notifications` `{title:"Écho live — validation finale",source:"hermes"}` → 201.
4. T+0,30 s : `#sonar.is-active` true · beacon `hidden` true · panneau `hidden` true.
5. T+1,05 s : beacon `hidden` false + `is-visible` true · panneau `hidden` true · badge d'onglet `hidden` true (un seul indicateur).
6. Clic sur `#echo-beacon` → panneau visible, `aria-expanded="true"`, première ligne « Écho live — validation finale » ; beacon masqué, badge d'onglet visible.
7. Onglet Chat : `/echo bonjour depuis le chat live` → bulle « Écho créé · ntf_… » (notification persistée côté API, `GET /v1/notifications` la renvoie).
8. Capture live conservée : `samples/screenshots/06-live-api-beacon.png` (capsule néon « 1 » au-dessus du bouton).

Remarque de harnais : la transition CSS du beacon n'avance qu'avec une frame de rendu ; dans l'outil de capture il faut une première capture (frame) puis environ 0,6 s pour voir l'opacité finale. En usage navigateur normal, la transition dure 0,35–0,42 s. Ce n'est pas un défaut du produit.

## Limites / non testé

- **Pas de test navigateur automatisé dans `npm test`** : les contrôles DOM/captures ont été faits avec l'outil navigateur de la session (Chromium, émulation `prefers-reduced-motion: no-preference` pour la capture du sonar). Le dépôt ne contient pas Playwright (zéro dépendance). Le parcours live (port 8790) a été exécuté à la main via CDP et l'API HTTP ; il est consigné ci-dessus.
- **Pas de test réel Telegram** (réseau) : hook et `sendMessage` testés avec payloads officiels et `fetch` injecté.
- **Pas de test de charge** : le débit est protégé par fenêtre fixe, pas benchmarké à 3 000 req/min.
- **Pas de test TLS/proxy** ni de test Windows natif (WebView2 overlay).
- **Paiement** : hors scope, rien n'est facturé.
- Les tests ne couvrent pas la rotation de `WHISPER_TELEGRAM_KEY` à chaud (redémarrage requis pour changer les variables d'environnement).
- Le rendu visuel final est **à valider par Kevin** ; l'échantillon et les captures sont la référence de validation.
