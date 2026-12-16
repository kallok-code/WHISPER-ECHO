# Journal des versions

## Non publié — WHISPER ECHO multi-agents (panneau AWEN)

- `modules/popup-awen-echo/awen_multi_agents.py` : panneau multi-agents et multi-sous-agents (état partagé `AWEN_AGENTS.json`, hiérarchie parent → enfants, terminés repliés, `—` si aucun pourcentage, badge SIMULATION, notifications priorisées/dédupliquées, instance unique par mutex, sans vol de focus, position persistée, mode discret, multi-écrans, anti-chevauchement via registre global des fenêtres AWEN).
- `awen_lock_progress.py` : inscription au registre global `%LOCALAPPDATA%\AWEN_ECHO\AWEN_FENETRES.json` (aucun changement visuel).
- Guide : `docs/USAGE_MULTI_AGENTS.md` ; tests : `test/popup_multi_agents.py` et EVALS runtime hors dépôt.
- Garde du popup : durée maximale de 4 h, y compris en mode persistant, et fermeture 4 s après 100 %.

## 1.2.0-rc.6 — ÉCHELLES AWEN (Kevin, 15 décembre 2026)

**ÉCHELLES AWEN** — la progression suit la table de Kevin : ÉCHO LV 1–10 · PRIMAL LV 11–25 · AWEN LV 26–50 · TITANE-INFINITY LV 51–∞.

- `joyaux.mjs` : `ECHELLES`, `xpDeNiveau`, `niveauDe`, `echelleDe` ; `palierDe` rend `echelle`, `echelle_titre`, `xp_palier`, `xp_suivant`, `pct_palier` ; plus de borne haute (TITANE-INFINITY sans fin).
- Table XP : ÉCHO 0 + n×80 · PRIMAL 800 + n×100 · AWEN 2300 + n×200 · TITANE-INFINITY 7300 + n×400.
- Joyaux historiques 1–9 conservés (Éclat → Joyau AWEN PRIMAL) ; niveau ≥ 10 → joyau de l'échelle.
- Texte popup : `Niv.14 🦋 Primal · PRIMAL · 1165/1200 XP` (1165 XP = LV 14, situé par Kevin « env lv 14+ »).
- `docs/JOYAUX_AWEN_PRIMAL.md` réécrit ; 20 tests `node --test` + `npm run check` = PASS.
- Fusionné par-dessus 1.2.0-rc.5 (le pilote local et `xp.json` neutre de rc.5 sont conservés tels quels).

## 1.2.0-rc.5 — préversion locale pour Windows

- Connexion Hermes [facultative et réversible](docs/QUOTIDIEN.md) pour suivre les phases d’un tour sans transmettre le texte de la conversation.
- Réutilisation des requêtes SQLite préparées sur une même connexion, avec une taille de cache limitée. Chaque exécution relit les données.
- `npm run seed` réserve un dossier temporaire distinct. Les clés de test restent dans un fichier privé. La [fenêtre facultative](modules/popup-awen-echo/README.md) requiert des identifiants explicites pour le suivi historique. La boucle vocale garde le son en mémoire et la transcription devient facultative.
- [Démarrage depuis les sources](README.md#ouvrir-une-boîte-locale-sous-windows), démo autonome et vérifications du pilote.

**Depuis 1.1.2**, suivre la [procédure de migration](README.md#passer-de-112-à-cette-préversion) avant le premier démarrage sur les données existantes. Les points sensibles sont la purge des messages expirés, les droits de lecture, la rotation des clés et le refus par défaut des webhooks sortants.

## 1.2.0-rc.4 — pilote portable du 15 décembre 2026

- Ouverture et retrait d’un pilote privé, jumelage à usage unique et rotation du secret après redémarrage. L’API standard reste indépendante.
- La consultation des compteurs mensuels exige maintenant `notify:read`, y compris dans les en-têtes et les erreurs de quota. L’envoi seul demeure possible.
- Rotation d’une clé sur la même boîte, journal HTTP optionnel expurgé, migration SQLite et restauration en quarantaine.
- Reprise optionnelle de l’observateur Hermes après interruption. Banc de charge borné et scénario du pilote dans Chrome.

## 1.2.0-rc.3 — candidat local du 15 décembre 2026

- Autorisations centralisées par méthode et par route. Le cœur relit les droits et le forfait dans la transaction avant de créer une notification. Un rejeu sans droit de lecture renvoie uniquement l’identifiant.
- Vérification des tickets au moment de leur utilisation. Journal SQLite des créations, changements de plan et révocations associé à la requête.
- Limitation du récepteur Telegram par adresse de connexion, par instance et par clé.
- **Changement à préparer avant migration** — les webhooks sont bloqués par défaut. Configurer les [destinations HTTPS exactes](docs/OPERATIONS.md#destinations-des-webhooks). Les échecs définitifs restent consultables localement jusqu’à leur suppression ou à l’expiration de la notification.
- Essais des autorisations, de processus SQLite concurrents, de la reprise des échecs et de la rétention. Les compteurs de débit et les abonnements en mémoire limitent toujours le service à une seule instance.

## 1.2.0-rc.2 — version candidate du 15 décembre 2026

- Clé applicative conservée en mémoire dans la page. La déconnexion ferme le flux, invalide les réponses tardives et vide les vues. L’illustration XP apparaît uniquement en démo.
- File SQLite des webhooks enregistrée avec la mutation. Nombre de tentatives limité, même identifiant de livraison au nouvel essai et reprise des éléments admissibles après redémarrage.
- Vérification de l’expiration à la lecture, à la modification et au rejeu. Nettoyage au démarrage, périodique et après une série de créations.
- Extension Hermes facultative pour les phases d’un tour, avec identifiant pseudonyme. Le pont peut distinguer les tâches et signaler une information périmée.
- Ajout du banc de plans et de restauration `scripts/qa-market.mjs` et des essais hors réseau `scripts/qa-hooks.py`. Voir [les limites de qualification](docs/QUALITY.md).

## 1.2.0-rc.1 — candidat local du 15 décembre 2026

- Réconciliation des pages de notifications après retour du flux, avec mise en mémoire des événements en vol et reprise après échec temporaire de ticket.
- Panneau en verre, icônes compactes, géométrie mobile, focus et clavier. Démo explicite hors réseau avec réinitialisation et commande de lecture.
- Contrat OpenAPI aligné sur les statuts observés, erreurs de validation et liste dynamique des adaptateurs.
- Portées contrôlées par opération, affichage en lecture seule, fermeture des flux et retrait des tickets de la clé révoquée dans le processus courant.
- Pont optionnel vers le fichier local du popup Windows. La voix et le microphone restent indépendants et désactivés dans le banc.
- Essai facultatif dans Chrome avec Puppeteer fourni par le banc. Aucun paquet externe supplémentaire requis en exécution normale.

## 1.1.2 — 2026-12-15

- Anneau de progression XP alimenté par `/xp.json` dans la bulle flottante. Cette fonction est ensuite réservée à la démonstration.

## 1.1.1 — 2026-12-15

- Onglets translucides, survol et état actif du panneau. Harmonisation de la commande « Tout lu ».

## 1.1.0 — 2026-12-15

- Panneau compact, icônes et indicateur de non-lus ajustés pour les petits écrans.
- Module `joyaux-awen-primal` et ligne de progression facultative dans la fenêtre Windows.

## 1.0.0 — 2026-12-15

- Première version indépendante du panneau, de la boîte et du chat.
- API locale avec SQLite, tickets de flux, quotas, webhooks signés et adaptateurs Hermes, Cline, GPS et Telegram.
- Démo autonome, documentation et automatisation des contrôles du dépôt.
