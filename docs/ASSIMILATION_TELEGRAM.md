# Assimilation Telegram — scan, étude, décisions · 1.2.0-rc.5

> Scan effectué le 2026-12-14 à partir de sources officielles : `https://core.telegram.org/bots/api`, `https://core.telegram.org/bots/webhooks`, `https://core.telegram.org/bots/faq/`, et le résumé officiel `https://core.telegram.org/bots/api/methods/setwebhook`.
> Page lue : la section « Recent changes » affiche **Bot API 10.5 (22 novembre 2026)** — la doc évolue encore (rich messages, widgets, TON, messages éphémères). Toute implémentation doit rester tolérante aux champs additionnels.

Le récepteur Telegram concerne le serveur standard `node src/cli.mjs`. Le [pilote local](PILOTE.md) le désactive. La commande de chat `/status` exige `chat` et `notify:read`. Sans lecture, l’API masque la consommation et refuse `/v1/usage`. Après une [rotation](ROTATION.md), actualiser `WHISPER_TELEGRAM_KEY` et redémarrer le serveur avec la nouvelle configuration.

## 1. Ce que le Bot API impose (faits sourcés)

| Sujet | Fait | Conséquence pour WHISPER-ECHO |
| --- | --- | --- |
| Transport | HTTPS, URL `https://api.telegram.org/bot<TOKEN>/<METHOD>` | Le token bot est **serveur uniquement** ; jamais dans le dépôt ni l'UI |
| Updates | Un `Update` porte `update_id` + **au plus un** autre champ (`message`, `edited_message`, `channel_post`, `callback_query`, …) | Normaliser en routant sur la clé hors `update_id` |
| Rétention | Updates gardés ≤ 24 h ; `getUpdates` ou webhook **mutuellement exclusifs** | En webhook : répondre vite `2XX`, sinon Telegram rejoue |
| Webhook — réseau | ports 443, 80, 88 ou 8443 ; TLS ≥ 1.2 ; CN/SAN = domaine ; IPv4 ; plages `149.154.160.0/20`, `91.108.4.0/22` ; redirections non suivies | Le hook local de WHISPER-ECHO est prévu derrière un reverse proxy TLS (le service n'expose pas TLS lui-même) |
| Secret webhook | `setWebhook(secret_token)` (1–256 car., `A-Za-z0-9_-`) → en-tête `X-Telegram-Bot-Api-Secret-Token` | Vérification à temps constant ; `WHISPER_TELEGRAM_SECRET` ; `401` sinon |
| `allowed_updates` | Filtre explicite des types ; ne s'applique pas aux updates déjà créés ; vide = tout sauf reactions/chat_member | Notre routeur accepte message/edited_message/channel_post/callback_query et **ignore poliment** le reste (`200 ignored`) |
| Idempotence | `update_id` sert à ignorer les rejeux | `Idempotency-Key: tg:<update_id>` ; un rejeu avec la même clé applicative répond `200 replayed:true` tant que la notification reste valide |
| Débit | ≈ 1 msg/s par chat, 20 msg/min par groupe, ≈ 30 msg/s en diffusion (1000/s avec Paid Broadcasts) | Le module `sendMessage` est séparé ; pas de diffusion en masse dans l'API |
| Texte | `sendMessage.text` ≤ 4096 caractères | Troncature du corps à 4000 car. ; `sendMessage` refuse > 4096 (testé) |
| Tokens/identifiants | Certains IDs dépassent 32 bits | Stockés en JSON sans conversion 32-bit ; jamais tronqués |

Utiliser un secret distinct du jeton du bot et protéger le transport par HTTPS. Le secret partagé ne signe pas le corps. Ne journaliser ni le jeton ni le secret.

## 2. Ce qui a été implémenté (WHISPER-ECHO)

- **`modules/adapters/telegram/adapter.mjs`**
  - `normalize(update)` → notification `source: "telegram"` : titre `Telegram · <prénom nom|@username|chat.title>`, corps `text` / `caption` / `[photo]` / `[document]` / `Position lat, lon` / …, `data` = `{update_id, kind, chat_id, message_id, from_id, username, date}`.
  - `callback_query` → titre `Telegram · <from>`, corps `Bouton : <data>`.
  - `sendMessage({token, chatId, text, parseMode, fetchImpl})` — sortant, token fourni à l'appel (pas de stockage), `4096` contrôlé, réponse `ok/result`.
- **`POST /v1/hooks/telegram`** — secret header vérifié (`WHISPER_TELEGRAM_SECRET`), propriétaire des échos = `WHISPER_TELEGRAM_KEY` (scope `notify:write`), déduplication `tg:<update_id>`, update non géré → `200 ignored`, config absente → `503`.
- **Chatbot façon Telegram** — `modules/chatbot/chatbot.mjs` + onglet Chat : bulles gauche/droite, `/start /help /status /list /read /echo /stats`. Réponses texte multi-lignes (`white-space: pre-wrap`), pas de Markdown risqué, pas de HTML interprété côté client (textContent).

Le [contrat du hook entrant](API.md#hook-telegram) fixe les seuils de connexion. Un proxy partage son compteur TCP entre ses clients. Une demande authentifiée consomme le débit de la clé, même lors d’un rejeu. Seule une nouvelle notification consomme le quota mensuel.

## 3. Choix et limites

| Choix | Raison / limite |
| --- | --- |
| Webhook entrant plutôt que `getUpdates` | pas de boucle de polling, livraison immédiate ; nécessite HTTPS public en production |
| Pas de `setWebhook` automatique | l'appel sortant engage un token et une URL publique : action opérateur explicite, hors scope du serveur local |
| Livraisons de notifications | Le service limite les webhooks aux [destinations HTTPS autorisées](OPERATIONS.md#destinations-des-webhooks). La fonction Telegram facultative `sendMessage` suit son propre parcours. |
| Chat « comme Telegram » ≠ clone | on reprend les codes (bulles, commandes slash, onglet Chat) sans recréer Telegram ni stocker des fils multi-utilisateurs |
| `allowed_updates` non géré par l'app | l'opérateur le règle à `setWebhook` ; notre adaptateur tolère tout update et ignore proprement l'inconnu |

## 4. Tests associés

`test/modules.test.mjs` : normalisation message + callback + type inconnu ; `sendMessage` (URL, corps, refus > 4096) ; hook sans config `503` ; secret faux `401` ; update valide `200` + notification créée source `telegram` ; rejeu `replayed:true` même id ; update inconnu `200 ignored`. Aucun appel réseau réel vers `api.telegram.org` (fetch injecté).
