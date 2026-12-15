# Changelog

## 1.0.0 — 2026-12-15

Première version indépendante de WHISPER-ECHO (front de notifications + API marché premium).

### Ajouté
- Interface « écho discret » : flash sonar bleu néon (3 anneaux + lavasse), bouton néon discret après le flash, panneau de verre ouvert uniquement au clic, détails, lu/rejet, onglet Chat façon Telegram.
- Serveur Node 24 sans dépendance : HTTP, SQLite WAL, SSE par tickets, webhooks HMAC, quotas/plans, idempotence, quotas marché.
- API `/v1` : notifications, stream, stats, usage, plans, ingest, chat, webhooks, hook Telegram, admin des clés/plans.
- Modules FORGE AWEN : adaptateurs `hermes`, `cline`, `gps`, `telegram` + chatbot `telegram-chatbot`.
- Échantillon design autonome + 5 captures 1440×900.
- 14 tests intégrés, `npm run check`, CI GitHub Actions.
- Documentation : API, architecture, design, marché premium, assimilation Telegram, modules, exploitation, qualité, sécurité.

### Décisions
- Aucune dépendance npm ; SQLite natif Node.
- Zéro paiement réel (facturation manuelle, upgrade par admin).
- Le design final reste soumis à validation humaine (échantillon fourni).
