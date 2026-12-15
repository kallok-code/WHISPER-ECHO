# Sécurité · 1.2.0-rc.5

## Signaler

Traite tout contenu de ce dépôt comme public. Signale un problème en privé au responsable du projet, via le signalement confidentiel GitHub si celui-ci est activé ou par un canal privé convenu. Indique la révision concernée, le comportement observé et un exemple synthétique. Évite les tickets publics contenant des détails sensibles.

Garde hors du dépôt les clés, tickets SSE, fichiers de configuration privés, bases SQLite, journaux, coordonnées réelles, conversations, identifiants et captures non expurgées. Contrôle aussi les échantillons générés et les archives. Une clé exposée doit être révoquée et remplacée.

## Modèle de sécurité

- **Clés API** `wsk_<préfixe>.<secret>` : seul le hachage SHA-256 et le préfixe sont stockés ; le token n'est affiché qu'une fois. Les clés admin `wadm_…` viennent de `WHISPER_ADMIN_KEY` ou `data/admin.key` sur le serveur standard (jamais commité).
- **Comparaisons** : temps constant pour l'admin, les clés et les secrets de webhook Telegram.
- **Permissions.** Précise les [portées minimales](API.md#portées-des-clés-applicatives) à l’émission. Sans `scopes`, toutes les portées applicatives sont accordées. Le droit de gérer des webhooks permet de transmettre des notifications à une destination autorisée. Réserve-le à un compte habilité à les recevoir.
- **Consommation.** Sans `notify:read`, une clé applicative reçoit un refus 403 sur `/v1/usage`. Le champ `usage` de `/v1/me`, les en-têtes `X-Quota-*` et les détails du refus 402 sont masqués. Les limites de débit restent visibles.
- **Rotation.** La [rotation du secret](ROTATION.md) conserve la boîte et coupe les flux de cette instance. En cas de compromission, ne pas accorder de grâce.
- **Isolation** : chaque clé accède uniquement à ses notifications ; l'admin est le seul à voir tous les échos.
- **Entrées.** Les types et tailles sont contrôlés. Les liens `deep_link` doivent utiliser HTTP ou HTTPS. Les corps JSON sont limités à 64 Ko, à 128 Ko pour Telegram et le champ `data` à 16 Ko.
- **Sessions temps réel** : ticket SSE aléatoire (24 octets), usage unique, TTL 60 s, jamais la clé API dans l'URL.
- **Webhooks.** Le serveur refuse par défaut les sorties. La [liste des destinations HTTPS](OPERATIONS.md#destinations-des-webhooks) s’applique à chaque tentative. Le destinataire vérifie la signature HMAC-SHA256 et l’horodatage, puis déduplique les événements.
- **En-têtes** : `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` restrictif, CSP `default-src 'self'` sur les pages HTML, `Cross-Origin-Resource-Policy: same-origin`.
- **CORS** : même origine uniquement par défaut ; les origines tierces exigent `WHISPER_CORS_ORIGINS`.
- **Écoute locale** : `127.0.0.1` par défaut ; pas de TLS intégré — utiliser un reverse proxy en production.
- **Contrôle statique** — `npm run check` échoue si un motif `wadm_...`, `whsec_...` ou `sk-...` long apparaît dans `src/`, `modules/` ou `public/`.
- **Frontend** : tout le contenu dynamique est injecté via `textContent` / `createElement` (pas d'innerHTML de données).

Le [pilote local](PILOTE.md) utilise un profil isolé, sans clé admin ni webhook sortant. Son code d’association est confidentiel et à usage unique. Le serveur standard `node src/cli.mjs` utilise des clés applicatives et n’active pas cette association.

## Frontières de confiance

- La démo intégrée utilise des données fictives en mémoire. En mode normal, la clé applicative reste en mémoire dans la page. Au démarrage, le client tente de retirer l’ancienne entrée `whisper-echo.key` de `localStorage` sans la relire. La déconnexion et `pagehide` ferment le flux et vident les vues. Si le stockage est bloqué, une ancienne entrée peut subsister. Révoque toute clé que tu n’utilises plus.
- Utilise une seule instance par base. Une révocation retire les tickets en attente et ferme les flux de cette instance. Les abonnements ouverts et les compteurs de débit restent locaux au processus.
- Le pont facultatif lit sur la boucle locale avec `WHISPER_POPUP_KEY`. Son fichier `WHISPER_HERMES.json` peut contenir le titre et le texte des anciens messages. En cas de lecture interrompue, le pont tente d’y inscrire un état inconnu. Vérifie toujours sa fraîcheur. Place-le hors du dépôt, dans un répertoire privé. Le pont n’active ni microphone ni service vocal.
- Les modules enregistrés s’exécutent dans le processus du serveur. Vérifie leur provenance, le manifeste et le code avant de les activer. Le contrôle statique ne détecte qu’une partie des motifs sensibles.
- SQLite conserve les secrets de signature et les corps sensibles des livraisons actives ou en échec. La [reprise locale](OPERATIONS.md#reprise-manuelle) exige une décision explicite. Une sauvegarde peut les contenir et réactiver une livraison lors de la restauration. Protège la base, la clé administrateur locale et les sauvegardes. Vérifie la signature sur le corps brut avant le traitement du message.
- Le [raccordement quotidien du pilote](QUOTIDIEN.md) conserve des signaux pseudonymes dans une file SQLite dédiée. Protéger cette file comme le profil. Le retrait de la liaison ne vaut pas effacement des notifications déjà importées.
- Les clés de démonstration de `npm run seed` sont écrites en clair dans un [dossier de test isolé](OPERATIONS.md#créer-des-données-de-test-isolées). Ne pas les partager.
- L’[extension Hermes](../integrations/hermes/whisper-echo/) transmet des états et un identifiant pseudonyme propre au processus. Les phases et leurs horaires restent des métadonnées d’activité à protéger.

## Limites connues

- Vérifie les droits effectifs de chaque route et de chaque commande du chat avant de déléguer une clé à un tiers. La liste des portées déclarées ne constitue pas un audit d’autorisation.
- Pas de protection CSRF dédiée : API sans cookies (auth par en-tête), donc pas de surface CSRF navigateur classique ; le hook Telegram est protégé par secret partagé.
- Le [hook Telegram](API.md#hook-telegram) limite les requêtes par adresse TCP et par instance avant de vérifier le secret. Le reste de l’API authentifiée applique des limites par clé. Il n’existe pas de compteur de débit partagé entre serveurs.
- Pas de chiffrement au repos pour `data/whisper.db` (poste local) ; les secrets DPAPI/OS ne sont pas gérés par ce service.
- Le [journal administratif](OPERATIONS.md#journal-administratif) couvre les modifications de clés. Il ne recense pas tous les accès et ne permet pas d’attribuer une clé administrateur partagée à une personne.
- Le [journal HTTP facultatif](JOURNAL.md) est désactivé par défaut. Protéger les sorties et les [archives de reprise](RECOVERY.md) hors du dépôt.
