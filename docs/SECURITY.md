# Sécurité

## Signaler

Dépôt privé/personnel : signaler à Kevin Thibault (Libellule ECO) directement. Ne pas ouvrir d'issue publique pour une faille.

## Modèle de sécurité

- **Clés API** `wsk_<préfixe>.<secret>` : seul le hachage SHA-256 et le préfixe sont stockés ; le token n'est affiché qu'une fois. Les clés admin `wadm_…` viennent de `WHISPER_ADMIN_KEY` ou `data/admin.key` (jamais commité).
- **Comparaisons** : temps constant pour l'admin, les clés et les secrets de webhook Telegram.
- **Moindre privilège** : scopes `notify:write`, `notify:read`, `stream`, `chat`, `webhooks:write` ; features verrouillées par plan (webhooks dès Pro).
- **Isolation** : chaque clé accède uniquement à ses notifications ; l'admin est le seul à voir tous les échos.
- **Entrées** : validation en liste blanche (longueurs, types, enums), `deep_link` http(s) uniquement, URLs de webhook https (http seulement localhost), redirections refusées, corps JSON bornés (64 Ko, 128 Ko hook Telegram), `data` ≤ 16 Ko.
- **Sessions temps réel** : ticket SSE aléatoire (24 octets), usage unique, TTL 60 s, jamais la clé API dans l'URL.
- **Webhooks** : signature HMAC-SHA256 `t.v1` avec horodatage ; le secret est montré une fois ; le client doit vérifier et rejeter au-delà de 300 s.
- **En-têtes** : `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` restrictif, CSP `default-src 'self'` sur les pages HTML, `Cross-Origin-Resource-Policy: same-origin`.
- **CORS** : même origine uniquement par défaut ; les origines tierces exigent `WHISPER_CORS_ORIGINS`.
- **Écoute locale** : `127.0.0.1` par défaut ; pas de TLS intégré — utiliser un reverse proxy en production.
- **Secrets** : aucun token, clé ni secret dans le dépôt ; `npm run check` échoue si un motif `wadm_...`, `whsec_...` ou `sk-...` long apparaît dans `src/`, `modules/` ou `public/`.
- **Frontend** : tout le contenu dynamique est injecté via `textContent` / `createElement` (pas d'innerHTML de données).

## Limites connues

- La clé API saisie dans l'UI est stockée dans `localStorage` (poste local) ; elle est révocable côté admin.
- Pas de protection CSRF dédiée : API sans cookies (auth par en-tête), donc pas de surface CSRF navigateur classique ; le hook Telegram est protégé par secret partagé.
- Pas de limitation de débit par IP (seulement par clé) ; le hook Telegram n'est pas limité par IP.
- Pas de chiffrement au repos pour `data/whisper.db` (poste local) ; les secrets DPAPI/OS ne sont pas gérés par ce service.
- Pas d'audit trail détaillé des actions admin (seulement `created_at`, `last_used_at`, `revoked_at`).
- Pas de journalisation structurée des requêtes (seulement les erreurs 500 si `quiet:false`).
