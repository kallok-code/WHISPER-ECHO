# Qualification de WHISPER-ECHO · 1.2.0-rc.6

La version candidate est destinée à des essais locaux. Les contrôles ci-dessous distinguent les tests automatisés, le rendu dans un navigateur, les échanges réseau réels et la réception par une personne.

## Vérifications reproductibles

À partir de la racine du projet, noter la révision, la version de Node, le système et le bilan de chaque commande. Conserver séparément les échecs, les tests ignorés et les scénarios non exécutés.

| Commande | Portée |
| --- | --- |
| `npm run check` | Syntaxe des scripts et du client, JSON, manifestes, registre extensible, fichiers requis et détection limitée de motifs sensibles |
| `npm test` | Suites `test/*.test.mjs` du répertoire de travail. Le bilan du lanceur donne les comptes de cette exécution. |
| `node --test test/docs.test.mjs` | Liens et contrat du guide HTTP, puis rejeu de ses exemples JSON sur le serveur en mémoire. Le test n’exécute pas PowerShell. |
| `node --test test/seed-demo.test.mjs` | Données de démonstration isolées de la configuration courante et absence de clé en sortie standard |
| `python -B test/popup_privacy.py` | Simulations du microphone, du service vocal et de la sélection explicite de sessions locales |
| `python -B test/popup_multi_agents.py` | Logique et CLI multi-agents, placement et registre partagé simulés sans fenêtre native |
| `python -B test/popup_garde_e2.py` | Limite de durée du popup et fermeture après 100 % |
| `python -B test/liaison_hermes.py` | Liaison et retrait sur un profil fictif ; nécessite PyYAML |
| `node --test test/store-performance.test.mjs test/performance.test.mjs` | Réutilisation des requêtes préparées, éviction, paramètres isolés et reprise après modification du schéma et fréquence d’écriture de la dernière activité. Ces tests ne mesurent pas la vitesse. |
| `node --test test/usage-scope.test.mjs` | Refus 403 sans lecture, masquage des compteurs et distinction entre débit et quota |
| `node --test test/rotation.test.mjs test/rotation-stream.test.mjs` | [Rotation](ROTATION.md), grâce, révocation, tickets et flux |
| `node --test test/migrations.test.mjs test/recovery.test.mjs` | [Migration](MIGRATIONS.md) et [reprise](RECOVERY.md) sur des bases de test |
| `node --test test/request-log.test.mjs test/pilot.test.mjs` | [Journal HTTP](JOURNAL.md) et profil pilote |
| `node --test test/delivery.test.mjs` | Expiration, écriture atomique, reprise après interruption, révocation et nombre maximal de tentatives |
| `node --test test/dead-letter.test.mjs` | Conservation des échecs, redémarrage, contrôle des droits et remise en file unique |
| `node --test test/webhook-policy.test.mjs` | Destinations exactes, résolution et connexion simulées, refus des redirections |
| `node --test test/permissions.test.mjs` | Portées applicatives, révocation des tickets et fermeture du flux dans une instance locale |
| `node --test test/scopes-matrix.test.mjs test/identity-refresh.test.mjs` | Matrice des droits, séparation des boîtes et changements de droits |
| `node --test test/quota-process.test.mjs` | Dernière place disponible, rejeux concurrents et baisse de plan après authentification |
| `node --test test/admin-audit.test.mjs test/admin-http.test.mjs` | Lien entre requête et journal administratif, annulation d’une modification si le journal échoue |
| `node --test test/telegram-limit.test.mjs test/telegram-http.test.mjs` | Débit par adresse, instance et clé avec données synthétiques |
| `node --test test/openapi.test.mjs` | Contrat réellement servi, ticket SSE, validation, erreur d’adaptateur, extension du registre et rejet des doublons |
| `node --test test/demo.test.mjs` | Client JavaScript avec DOM simulé, commandes de démonstration, retour du focus, clavier, réinitialisation et reprise réseau simulée |
| `node --test test/popup.test.mjs` | API temporaire locale, entrée synthétique Hermes, fichier JSON et isolation par clé |
| `npm run sample` | Reconstruction de `samples/whisper-design-sample.html` à partir des fichiers de `public/`. Vérifier ensuite le fichier dans un navigateur. |

Les tests concurrents vérifient des transactions SQLite sur une base temporaire. Ils ne qualifient pas le partage de flux ou de compteurs en exploitation.

Les commandes ciblées rejouent des sous-ensembles de la suite générale. Les additionner au bilan de `npm test` compterait deux fois les mêmes cas. Le lecteur Python du [pont Windows](../modules/popup-awen-echo/README.md) demande un essai distinct avec `WHISPER_TEST_POPUP_TK=1`. Même activé, le test de lecture sans fenêtre laisse le rendu natif à contrôler.

## Bancs complémentaires

```sh
node scripts/qa-market.mjs --targets
node scripts/qa-market.mjs
python -B scripts/qa-hooks.py
```

Le premier appel affiche les seuils avant mesure. Le second utilise une base SQLite temporaire et un serveur sur la boucle locale. Il parcourt les plans dans les deux sens, contrôle les refus et l’isolation, puis vérifie la sauvegarde à chaud, la réouverture et la restauration dans un fichier distinct. Les compteurs mensuels sont initialisés à une unité du plafond. L’horloge du service est simulée pour tester le changement de fenêtre de débit. Les latences proviennent de l’horloge monotone réelle.

Le banc chronomètre des opérations HTTP séquentielles par plan et des événements sur une seule connexion SSE Premium. Le rapport JSON donne les centiles p50, p95 et p99, les refus attendus et le nettoyage. Le client et le serveur partagent le même processus. Ces résultats ne permettent pas d’extrapoler un débit soutenu ou une disponibilité.

Le [générateur de démonstration](OPERATIONS.md#créer-des-données-de-test-isolées) écrit des clés de test en clair dans un fichier privé. Vérifier sur un dossier neuf que sa sortie JSON ne contient aucune clé.

Le contrôle Python de l’[observateur Hermes](../integrations/hermes/whisper-echo/) reste hors réseau. L’activation dans un agent et le rendu natif demandent leurs propres essais.

Le [banc d’endurance](ENDURANCE.md) distingue la vérification courte de l’essai complet. Conserver les seuils et le résultat de chaque exécution.

## Navigateur sous Windows

Le [workflow préparé](../.github/workflows/ci.yml) définit les tests et les vérifications du dépôt sous Linux et Windows. Il installe PyYAML pour le test de liaison, en plus des tests Python du popup et de l'observateur. Les tâches demandent `contents: read` et désactivent la persistance des identifiants de récupération du dépôt. Une tâche distincte prévoit Chrome sous Windows et installe Puppeteer dans un répertoire temporaire externe au produit. Il lance `node scripts/qa-pilot-browser.mjs` pour le profil associé par code, puis `node scripts/qa-browser.mjs` pour la démo. Le fichier de configuration ne prouve pas l’exécution du workflow. Vérifier le résultat et la révision dans GitHub Actions. Le serveur standard `node src/cli.mjs` et le [pilote](PILOTE.md) se lancent séparément.

Pour reproduire le banc navigateur, fournir `puppeteer` dans le dossier `node_modules` du banc, définir `NODE_PATH` sur ce dossier et `WHISPER_QA_BROWSER` sur le chemin de Chrome. Exécuter les deux commandes du workflow depuis la racine du dépôt. Le test du pilote emploie un profil temporaire. Il vérifie notamment le refus d’un mauvais code, l’association, la réception de l’exemple, la déconnexion et la conservation du même message après redémarrage.

## Essai du pilote depuis les sources

1. Suivre le [démarrage Windows](../README.md#ouvrir-une-boîte-locale-sous-windows) depuis un dossier extrait neuf. Vérifier que le navigateur ouvre l’adresse locale de la console.
2. Utiliser **T**, consulter « Essai du pilote », puis quitter avec **Q**. Relancer le même profil, entrer le nouveau code et retrouver le message encore valide.
3. En cas de [raccordement quotidien à Hermes](QUOTIDIEN.md), utiliser un profil d’essai et vérifier le début et l’issue d’un tour. Contrôler l’absence de texte de conversation dans la file et dans les notifications. Répéter avec le pilote fermé et le rouvrir avant l’expiration des signaux. Comparer les identifiants pour écarter les doublons. Retirer le raccordement, effectuer un nouveau tour et vérifier que les phases de ce tour ne parviennent plus à la boîte.
4. Distinguer ce contrôle du test ponctuel **H** et des essais hors connexion. Exclure les codes, les clés, les conversations, les chemins privés et les profils des pièces partagées.

## Matrice de contrôle

| Famille | Observation attendue |
| --- | --- |
| API et sécurité | Distinguer les erreurs 401, 403 et 404. Vérifier validation des champs, taille, origine, en-têtes, cloisonnement des clés et absence de secrets dans les listes. |
| Débit et plans | Distinguer refus de quota 402, débit 429 avec `Retry-After` et restriction de plan 403. Vérifier les compteurs et le retour limité à `id` au rejeu en écriture seule, en création directe et en ingestion. |
| Webhooks | Contrôler le refus par défaut, les destinations exactes, la résolution publique, le refus des redirections et la signature. Utiliser uniquement le récepteur local prévu par le banc hors CLI. |
| SSE | Exiger un nouveau ticket après usage. Observer la réception, la reconnexion, le traitement d’un événement en cours de pagination et l’absence de doublon dans la liste. |
| Registre | Vérifier les modules déclarés dans le registre dans `/ready`. Dans une instance de test, modifier le registre et comparer l’adaptateur annoncé dans OpenAPI au routage effectif. |
| Cycle de vie | Vérifier le curseur, le rejet, l’expiration et le retrait des reçus associés. Contrôler que les autres messages et le compteur mensuel sont conservés. |
| Telegram et GPS | Utiliser des données synthétiques et un transport simulé pour les appels externes. Contrôler conversion, erreurs et rejet des mises à jour non prises en charge. |

## Parcours manuel à renouveler

1. Ouvrir le fichier autonome ou `/?demo=1`. Déclencher un flash avec le panneau fermé, puis ouvrir la liste. Vérifier qu’un seul indicateur est visible, que le détail ne s’ouvre qu’après sélection et que Retour rétablit le focus.
2. Fermer successivement depuis le chat et depuis un détail. Après chaque fermeture, créer une alerte et sélectionner le bouton lumineux. Le panneau doit afficher la liste, avec l’alerte encore non lue.
3. Tester `/echo essai`, `/list` et `/read <id>`. Contrôler le compteur, le refus d’un identifiant ambigu, la navigation au clavier et la réinitialisation. Refaire l’essai sur petit écran et avec réduction des animations.
4. Dans un environnement isolé, ouvrir `/` sans mode démo. Contrôler `/health`, `/ready`, la clé applicative et le flux. Créer un écho par API, le relire, interrompre puis rétablir le flux et comparer chaque identifiant actif à la liste paginée.
5. Tester le refus d’une clé révoquée pour les nouveaux appels. Vérifier séparément le traitement d’un ticket en attente et d’un flux ouvert dans le même processus. Expurger toutes les traces conservées.

## Historique et limites

Les anciennes captures et les résultats d’autres révisions ne qualifient pas cette version. Joindre le bilan et les limites de chaque essai au manifeste de la copie testée.

Un DOM simulé ne mesure ni le contraste, ni l’animation, ni le comportement d’un lecteur d’écran. La validation de la charge, du proxy TLS, du service Telegram distant, du rendu Windows, des droits en environnement partagé et de la restauration en exploitation requiert des essais dédiés. Les objectifs du catalogue ne sont pas des performances garanties. Aucun paiement ou accord client n’est attesté par ces essais.

## Fenêtre Windows

Sur un poste Windows de test disposant de Tk, exécuter `python -B scripts/qa-popup.py` depuis le projet. Une fenêtre temporaire est créée, agrandie et réduite puis fermée. Le script contrôle le texte fictif, la visibilité Tk, la zone de travail et le retour à la position initiale. Il ne capture pas le bureau. L'effet de verre, la lisibilité humaine, le déplacement entre plusieurs moniteurs et les différents facteurs DPI restent à examiner séparément.

## Particularités de la RC5

Le champ last_used_at est écrit au premier accès puis au plus une fois par minute en temps normal. Les contrôles de clé et de portée restent appliqués à chaque demande. Pour les créations HTTP concomitantes, une transaction regroupe jusqu’à 16 demandes. Chaque demande a son point de reprise. La confirmation, le flux et la livraison attendent la validation du groupe. Les tests couvrent la révocation en attente, l’erreur individuelle, l’échec du COMMIT, le rejeu et l’arrêt du serveur.

Avec le Python de Hermes et PyYAML déjà disponibles, exécute aussi `python -B test/liaison_hermes.py`. Ce test utilise un faux profil. Le test navigateur ouvre aussi les deux adresses de la documentation et vérifie que le bas de la page reste accessible sur téléphone et ordinateur.
