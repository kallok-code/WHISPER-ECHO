# WHISPER-ECHO · Catalogue de plans · 1.2.0-rc.5

## Positionnement

WHISPER-ECHO est une API locale de notifications avec interface web, flux SSE, ingestion multisource et webhooks signés. Le [registre extensible](../modules/registry.json) recense les adaptateurs et modules livrés. Le pont Windows reste facultatif et indépendant.

Le catalogue de `GET /v1/plans` décrit des offres envisagées. Les prix, les objectifs de disponibilité et les quotas ne démontrent ni vente, ni engagement contractuel, ni capacité mesurée. La démo autonome utilise uniquement des données fictives et ne consomme aucun quota serveur.

## Consulter les plans

Les tarifs indicatifs en dollars canadiens, les limites mensuelles, la rétention et les fonctions de chaque plan figurent dans [le catalogue livré](../config/plans.json). Pour vérifier les valeurs de l’instance en cours, consulter `GET /v1/plans`. La facturation et le paiement ne sont pas intégrés.

Un plan Pro ou supérieur rend la fonctionnalité de webhooks admissible. Il faut aussi la portée `webhooks:write` et une [destination autorisée par le serveur](OPERATIONS.md#destinations-des-webhooks).

## Comportements à vérifier en pilote

1. **Versionnement** — préfixe `/v1`, OpenAPI 3.1 servi à `/openapi.json`, en-tête `X-Whisper-Version` sur chaque réponse.
2. **Observabilité client** — `X-Request-Id` sur chaque requête, erreurs JSON normalisées avec `request_id`.
3. **Quota et débit.** Les compteurs `X-RateLimit-*` concernent le débit et `Retry-After` accompagne le 429. Sans lecture, `/v1/usage` renvoie 403, `/v1/me` omet `usage` et les réponses masquent `X-Quota-*` ainsi que les détails du 402.
4. **Idempotence** — `Idempotency-Key` (≤ 100 car.) sur création directe et ingestion. Utiliser un identifiant distinct par source et événement, car la déduplication partage le même espace pour une clé applicative. Voir [le contrat de rejeu](API.md#rejeu). Avant expiration, un rejeu renvoie `200` + `Idempotent-Replayed: true`, sans double comptage.
5. **Isolation** — chaque clé ne voit que ses échos ; l'admin voit tout ; `404` sur les identifiants d'autrui.
6. **Sécurité** — clés hachées (SHA-256), comparaison à temps constant, en-têtes de sécurité, CSP, origines CORS autorisées, corps bornés, URLs contrôlées, SSE par ticket à usage unique.
7. **Webhooks signés** — signature HMAC-SHA256 horodatée (`t=…,v1=…`), [file SQLite persistante](OPERATIONS.md#livraisons-en-attente), plafond réglable de 1 à 6 tentatives par cycle, 2 par défaut. Le [rejeu des échecs](OPERATIONS.md#reprise-manuelle) est manuel. Le récepteur doit dédupliquer les événements.
8. **Cycle de vie des clés.** Vérifier émission, [rotation](ROTATION.md), révocation et changement de plan.
9. **Tests reproductibles** — `npm test` (bilan produit à chaque exécution) et `npm run check` (syntaxe, registre, secrets).
10. **Catalogue.** Les plans sont déclarés dans `config/plans.json`. Le serveur standard utilise `data/whisper.db` par défaut.

## Facturation et changement de plan

- `billing: monthly_manual`, `checkout: contact` dans `config/plans.json`.
- L'upgrade s'applique par `POST /v1/admin/keys/{id}/plan { "plan": "business" }` (clé admin).
- **Aucun paiement réel n’est intégré.** La facturation, les remboursements et le rapprochement des transactions demandent une infrastructure et une validation distinctes.
- Les compteurs sont mensuels UTC (`usage.period = YYYY-MM`) ; le quota est vérifié à la création, pas au listing.

Le [banc local](QUALITY.md#bancs-complémentaires) vérifie les changements de plan et les plafonds avec des données synthétiques. Le [banc d’endurance](ENDURANCE.md) mesure une charge locale bornée.

## Essai client avec le serveur standard

Ces étapes concernent `node src/cli.mjs`. Le [pilote local](PILOTE.md) utilise une boîte distincte sur le plan Business avec association par code, sans administration, Telegram ni webhooks sortants. Aucun achat n’est déclenché.

1. Émettre une clé par `POST /v1/admin/keys` en indiquant le nom, le plan et les [portées utiles](API.md#portées-des-clés-applicatives). Conserver le jeton en lieu sûr.
2. Consulter `GET /v1/me` pour le plan et `GET /v1/plans` pour le catalogue. Le suivi de consommation exige `notify:read`.
3. Ingestion : `/v1/notifications` ou `/v1/ingest/:adapter` avec `Idempotency-Key` par événement métier.
4. Temps réel : `POST /v1/stream/ticket` → `EventSource`/fetch SSE (ticket 60 s).
5. Détail : `GET /v1/notifications?unread=1` → `PATCH read` → `DELETE` (rejeter).
6. Webhooks (Pro+) : enregistrer l'URL, garder le `secret`, vérifier la signature côté récepteur.
7. Vérifier `/health` et `/ready`. Avec `notify:read`, consulter `/v1/stats` et `/v1/usage`. Vérifier les livraisons dans SQLite.
8. En fin de pilote, retirer les webhooks concernés, révoquer la clé avec `POST /v1/admin/keys/{id}/revoke` et vérifier séparément les sessions, les tickets et les données résiduelles.

## Limites pour un déploiement commercial

- Une seule instance par base. Les boîtes sont séparées par clé applicative. La facturation reste manuelle.
- Le serveur requiert un mandataire pour TLS. Les limites de débit en mémoire restent locales à l’instance. Le [hook Telegram](API.md#hook-telegram) ajoute un contrôle par adresse de connexion.
- La [purge](OPERATIONS.md#rétention) retire les notifications expirées, les envois en attente ou en échec et leurs reçus. Les sauvegardes, les agrégats et le journal administratif suivent leur propre cycle de conservation.
- Sans liste de destinations HTTPS, le serveur refuse tout webhook sortant.
- Telegram : webhook entrant testé hors réseau ; l'envoi sortant `sendMessage` est un module (token côté serveur, jamais dans le dépôt).
- Les SLA affichés sont des cibles catalogue, pas des engagements mesurés.
