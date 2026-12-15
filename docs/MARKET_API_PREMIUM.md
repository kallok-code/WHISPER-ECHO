# WHISPER-ECHO Market API — grade business / premium

## Positionnement

WHISPER-ECHO est vendu comme **API marché premium de notifications discrètes** : un écho temps réel (SSE), une ingestion multi-sources (Hermes, Cline, GPS, Telegram), des webhooks signés, une console web autonome et un chatbot de commandes. Le produit est **auto-hébergé local-first** ; le « marché » est le catalogue de plans exposé par `GET /v1/plans`, prêt à être branché sur une caisse ou un portail (non inclus).

## Grille de plans (indicative, CAD, TTC non géré)

| | Free | Pro | Business | Premium |
| --- | ---: | ---: | ---: | ---: |
| Prix/mois | 0 $ | 12 $ | 49 $ | 149 $ |
| Échos/mois | 200 | 5 000 | 50 000 | 500 000 |
| Requêtes/min | 30 | 120 | 600 | 3 000 |
| Rétention | 7 j | 30 j | 90 j | 365 j |
| Tags max | 5 | 10 | 20 | 50 |
| Webhooks | non | oui | oui | oui |
| SSE, chat, ingestion | oui | oui | oui | oui |
| Priorité | non | non | oui | oui |
| SLA cible | best effort | 99,5 % | 99,9 % | 99,95 % |

*Les prix et SLA sont des métadonnées de catalogue ; aucun paiement, aucune facturation et aucune garantie contractuelle ne sont automatisés dans ce dépôt.*

## Contrat de qualité « premium »

1. **Versionnement** — préfixe `/v1`, OpenAPI 3.1 servi à `/openapi.json`, en-tête `X-Whisper-Version` sur chaque réponse.
2. **Observabilité client** — `X-Request-Id` sur chaque requête, erreurs JSON normalisées avec `request_id`.
3. **Quotas et débit lisibles** — `X-RateLimit-Limit/Remaining/Reset`, `X-Quota-Limit/Used/Remaining/Reset`, `Retry-After` sur 429, `402 quota_exceeded` détaillé (`plan`, `quota`, `used`, `period`, `upgrade`).
4. **Idempotence** — `Idempotency-Key` (≤ 100 car.) sur création directe et ingestion ; rejeu = `200` + `Idempotent-Replayed: true`, sans double comptage.
5. **Isolation** — chaque clé ne voit que ses échos ; l'admin voit tout ; `404` sur les identifiants d'autrui.
6. **Sécurité** — clés hachées (SHA-256), comparaison à temps constant, en-têtes de sécurité, CSP, CORS allowlist, corps bornés, URLs contrôlées, SSE par ticket à usage unique.
7. **Webhooks fiables** — signature HMAC-SHA256 horodatée (`t=…,v1=…`), 2 tentatives, timeout 4 s, journal des livraisons (`webhook_deliveries`).
8. **Cycle de vie des clés** — émission, liste sans secret, révocation immédiate, changement de plan à chaud, effet au prochain appel.
9. **Tests reproductibles** — `npm test` (14 tests, 0 dépendance) et `npm run check` (syntaxe, registre, secrets).
10. **Unicité** — aucun second registre : le catalogue est `config/plans.json`, l'état est `data/whisper.db`.

## Facturation et upgrades (état vrai)

- `billing: monthly_manual`, `checkout: contact` dans `config/plans.json`.
- L'upgrade s'applique par `POST /v1/admin/keys/{id}/plan { "plan": "business" }` (clé admin).
- **Aucun paiement réel n'est branché** ; aucun numéro de carte, aucune clé de paiement, aucun webhook de facturation. C'est une décision explicite : le jour où un prestataire est choisi, brancher le checkout sur l'endpoint admin existant.
- Les compteurs sont mensuels UTC (`usage.period = YYYY-MM`) ; le quota est vérifié à la création, pas au listing.

## Onboarding client (procédure)

1. Admin crée une clé : `POST /v1/admin/keys {name, plan}` → noter le `token` (affiché une fois).
2. Client : `GET /v1/me` pour voir plan + quota ; `GET /v1/plans` pour le catalogue.
3. Ingestion : `/v1/notifications` ou `/v1/ingest/:adapter` avec `Idempotency-Key` par événement métier.
4. Temps réel : `POST /v1/stream/ticket` → `EventSource`/fetch SSE (ticket 60 s).
5. Détail : `GET /v1/notifications?unread=1` → `PATCH read` → `DELETE` (rejeter).
6. Webhooks (Pro+) : enregistrer l'URL, garder le `secret`, vérifier la signature côté récepteur.
7. Supervision : `/health`, `/ready`, `/v1/stats`, `/v1/usage` ; journalisation des livraisons dans SQLite.
8. Fin de contrat : `POST /v1/admin/keys/{id}/revoke` (immédiat ; les webhooks de la clé restent en base mais plus aucun écho n'est créé).

## Limites explicites du grade « business »

- Pas de multi-tenant avec base séparée ni facturation automatisée ; isolation logique par clé.
- Pas de TLS natif, pas de rate limit par IP (par clé), pas de WAF.
- Pas de purge planifiée au-delà du nettoyage d'expirés à la création (tous les 50 échos) ; `data/` à sauvegarder/utiliser en solo.
- Webhooks sortants uniquement sur URL déclarées par le client ; aucune sortie automatique ailleurs.
- Telegram : webhook entrant testé hors réseau ; l'envoi sortant `sendMessage` est un module (token côté serveur, jamais dans le dépôt).
- Les SLA affichés sont des cibles catalogue, pas des engagements mesurés.
