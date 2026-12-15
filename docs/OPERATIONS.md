# Exploitation locale

## Démarrer / arrêter

```sh
node src/cli.mjs                 # port 8788, 127.0.0.1, data/whisper.db
WHISPER_PORT=9000 node src/cli.mjs
```

Sortie JSON au démarrage : `url`, `admin_key_file` (ou `admin_key_ephemeral`), `started_at`. `SIGINT`/`SIGTERM` ferment proprement le serveur et SQLite.

## Données

- `data/whisper.db` — SQLite WAL (+ `-wal`, `-shm`). Ignoré par git.
- `data/admin.key` — clé admin en clair sur le poste (permissions 600 sous Unix ; ACL utilisateur Windows). En production, préférer `WHISPER_ADMIN_KEY` injecté par le gestionnaire de secrets.
- Sauvegarde : copier la base à froid (`SIGINT` puis copie), ou `sqlite3 data/whisper.db ".backup data/backup.db"`.
- Purge automatique : les notifications expirées sont supprimées tous les 50 échos créés ; les échos expirés sont exclus des listes/stats.

## Clés et rotation

```sh
ADMIN=$(cat data/admin.key)
# émettre
curl -sS -X POST http://127.0.0.1:8788/v1/admin/keys -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' -d '{"name":"hermes-prod","plan":"business"}'
# lister (jamais de secret)
curl -sS http://127.0.0.1:8788/v1/admin/keys -H "Authorization: Bearer $ADMIN"
# révoquer
curl -sS -X POST http://127.0.0.1:8788/v1/admin/keys/<id>/revoke -H "Authorization: Bearer $ADMIN"
# changer de plan
curl -sS -X POST http://127.0.0.1:8788/v1/admin/keys/<id>/plan -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' -d '{"plan":"premium"}'
```

Rotation : émettre la nouvelle clé, basculer les clients, révoquer l'ancienne (la révocation est immédiate ; les tickets SSE déjà émis restent valides au plus 60 s).

## Supervision

- `GET /health` — liveness (200 si le processus répond).
- `GET /ready` — SQLite `ok` + nombre de modules chargés.
- `GET /v1/stats` (clé) — total, non-lus, par source et niveau.
- `GET /v1/usage` (clé) — consommation du mois, quota, reset.
- `webhook_deliveries` — journal des tentatives de webhooks (statut, code HTTP, erreur, tentative).

## Observabilité et erreurs

- `X-Request-Id` renvoyé sur chaque réponse ; les erreurs 500 ne détaillent pas l'interne au client (journal côté processus, `quiet:false` en CLI).
- En cas de `429` : respecter `Retry-After`. En cas de `402` : quota mensuel atteint (changer de plan ou attendre la période suivante UTC).

## Réseau et TLS

Le serveur écoute sur `127.0.0.1` et ne fait pas TLS. Pour un accès hors poste :
1. Reverse proxy HTTPS (Caddy/Nginx) → `http://127.0.0.1:8788`.
2. Secrets Telegram et webhooks en HTTPS public uniquement.
3. Ajouter l'origine du front dans `WHISPER_CORS_ORIGINS` si servi sur un autre domaine.
4. Ne jamais écrire `WHISPER_HOST=0.0.0.0` sans pare-feu ni proxy.

## Overlay sur le bureau (Windows)

Charger `http://127.0.0.1:8788/?overlay=1` dans une fenêtre WebView2/WPF sans bordure, fond transparent, `WS_EX_TOPMOST | WS_EX_NOACTIVATE` si souhaité ; le `backdrop-filter` floute le bureau derrière, `pointer-events` reste limité aux boutons/panneau. Ce dépôt ne fournit pas l'hôte WPF (hors périmètre, le frontend AWEN existant en est un exemple).

## Dépannage

| Symptôme | Vérifier |
| --- | --- |
| Le sonar ne joue pas | `prefers-reduced-motion` (fallback halo statique), onglet actif, SSE `X-Read` — inspecter le DOM `.sonar.is-active` |
| Le bouton néon n'apparaît pas | un écho non lu existe (`unreadCount > 0`), panneau fermé ; vérifier `#echo-beacon.hidden` |
| `/v1/stream` 401 | ticket expiré (60 s) ou déjà utilisé → redemander `POST /v1/stream/ticket` |
| `402 quota_exceeded` | `GET /v1/usage` ; upgrade `POST /v1/admin/keys/{id}/plan` |
| Webhook non reçu | `webhooks` actif + événement abonné, `webhook_deliveries`, URL https et joignable, signature vérifiée côté client |
| Hook Telegram 503 | `WHISPER_TELEGRAM_SECRET` et `WHISPER_TELEGRAM_KEY` définis, clé active avec scope `notify:write` |
