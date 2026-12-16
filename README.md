# WHISPER·ECHO · 1.2.0-rc.5

**Une boîte de notifications locale pour Windows.** Quand une tâche se termine, un flash discret apparaît dans la page. Le bouton lumineux donne accès aux messages non lus. Tu choisis quand consulter les détails, marquer une alerte comme lue ou la rejeter.

Cette préversion fonctionne avec une seule instance par base SQLite. Pour un premier essai, tu peux utiliser la démo sans installation ou lancer le pilote avec Node.js 24 ou plus récent. Aucun paquet npm tiers ni compte externe n’est requis pour ces deux parcours.

> **Déjà en 1.1.2 ?** Avant d’ouvrir une ancienne base, lis les [consignes de migration](#passer-de-112-à-cette-préversion).

## Découvrir le panneau sans installer de serveur

Télécharge et extrais le dépôt, puis ouvre [whisper-design-sample.html](samples/whisper-design-sample.html) dans ton navigateur. Les alertes et la progression affichées sont fictives. La démo fonctionne hors ligne.

1. Choisis **Écho flash** en gardant le panneau fermé. Clique sur le bouton lumineux, puis sur une alerte pour lire son détail.
2. Dans **Chat**, essaie `/echo Essai` et `/list`. Les commandes agissent sur les exemples de la page.
3. Essaie **Aperçu verre**, puis **Style système** pour rétablir tes préférences. **Réinitialiser** ramène les exemples de départ.

## Ouvrir une boîte locale sous Windows

Choisis un dossier privé, local et sans synchronisation. Vérifie que `node --version` indique au moins la version 24. Choisis le lancement qui correspond à ton téléchargement.

**Archive portable Windows** — Extrais toute l’archive, puis double-clique sur `Ouvrir-Whisper.cmd`. Le [guide du pilote](docs/PILOTE.md) décrit aussi la vérification et le retrait du dossier portable.

**Code source GitHub** — Ouvre PowerShell dans le dossier qui contient `package.json` et lance cette commande. Elle utilise les fichiers du dépôt et conserve ton profil dans le dossier de données local de ton compte Windows.

```powershell
node scripts/ouvrir-pilote.mjs
```

Les deux modes de lancement utilisent des dossiers de profil distincts. Pour retrouver ta boîte, reprends le même mode et le même dossier.

1. Garde la fenêtre de commande ouverte. Si le navigateur ne s’ouvre pas, suis le lien local affiché dans cette fenêtre.
2. Saisis le code à usage unique dans la page et choisis **Connecter**. Si le code a expiré ou si tu recharges la page, tape **N** puis Entrée dans la fenêtre de commande.
3. Ferme le panneau avec Échap. Tape **T** puis Entrée dans la fenêtre de commande. Dans le navigateur, ouvre le bouton lumineux et retrouve **Essai du pilote**.
4. Tape **Q** puis Entrée pour arrêter le pilote. Relance-le et utilise le nouveau code pour retrouver les messages encore disponibles.

Fermer le panneau conserve la session. **Déconnecter** coupe le flux et vide la page. La clé reste en mémoire le temps de la session. Le redémarrage et toute nouvelle association réussie remplacent l’ancien accès.

## Suivre une tâche Hermes

Le pilote fonctionne sans Hermes. La commande **H** lance un essai volontaire dans un profil temporaire avec les [prérequis locaux](docs/PILOTE.md#essai-hermes-volontaire). Pour suivre les tâches habituelles, consulte le [guide de connexion et de retrait](docs/QUOTIDIEN.md). Le script Python de liaison pour Windows est facultatif. Tu n’as aucune clé à saisir dans Hermes. Le dépôt ne fournit aucun profil personnel ni configuration Hermes prête à activer.

Les phases du tour et leurs identifiants pseudonymes passent par une file SQLite locale dédiée. Le pilote importe les signaux disponibles au démarrage puis pendant son fonctionnement. Le texte de la conversation reste exclu. La file a une durée de conservation et une capacité limitées. Une longue interruption peut donc créer des trous dans l’historique.

## Brancher une application à l’API

Le serveur standard utilise une base et des clés distinctes du pilote. Depuis la racine du dépôt, lance `node src/cli.mjs`. Par défaut, le serveur écoute sur `127.0.0.1:8788`. Ouvre `http://127.0.0.1:8788/ready` pour vérifier la base et les modules chargés. Arrête le serveur avec Ctrl+C.

- Suis le [guide de l’API](docs/API.md) pour créer une clé applicative adaptée, envoyer un message et le relire. Garde la clé d’administration hors du navigateur.
- Les [adaptateurs](docs/MODULES_FORGE_AWEN.md) prennent en charge Hermes, Cline, GPS et Telegram. Le contenu envoyé directement à l’API dépend de l’application qui l’émet.
- Le [guide d’exploitation](docs/OPERATIONS.md) couvre les destinations HTTPS autorisées, la rétention et les échecs de livraison. Les webhooks sortants sont bloqués par défaut.

## Passer de 1.1.2 à cette préversion

Ces étapes concernent la base du serveur standard. L’ouverture d’un profil pilote neuf laisse cette base à part.

1. Arrête l’ancien serveur et conserve une [sauvegarde vérifiée](docs/RECOVERY.md) hors du dépôt. Protège séparément la configuration et la clé d’administration.
2. Répète la [migration SQLite](docs/MIGRATIONS.md) sur une copie isolée. Contrôle les échéances reconstituées avant de lancer le moteur. Il purge les messages expirés et leurs livraisons associées dès le démarrage.
3. Vérifie les [droits](docs/API.md#portées-des-clés-applicatives) et les [règles de rejeu](docs/API.md#rejeu) des clients. La consultation des compteurs exige la lecture. Réautorise uniquement les [destinations de webhooks](docs/OPERATIONS.md#destinations-des-webhooks) nécessaires.
4. Vérifie la liste, la réception d’un message et le compteur mensuel avant la reprise. Pour revenir en arrière, conserve la version précédente et restaure sa sauvegarde dans un dossier séparé. La restauration en quarantaine neutralise les accès et les destinations.

## Limites et vérification

- Le pilote utilise un port temporaire sur la boucle locale. Il laisse l’administration, Telegram et les webhooks sortants désactivés. La notification apparaît dans la page du navigateur. Une [fenêtre Windows facultative](modules/popup-awen-echo/README.md) existe séparément.
- Les bases et les sauvegardes ne sont pas chiffrées par WHISPER. Protège les dossiers et ne diffuse jamais un profil utilisé, un code, une clé ou une capture contenant des données privées.
- Une seule instance par base est prise en charge. Les tickets de flux et les limites de débit vivent en mémoire. Le catalogue de forfaits ne déclenche aucun paiement. Cette préversion ne garantit ni disponibilité ni fonctionnement en hébergement public.
- Pour contrôler la copie locale, lance `npm run check` puis `npm test` à la racine. Les [essais complémentaires](docs/QUALITY.md) couvrent le navigateur, la reprise et l’endurance. Consulte aussi les [mesures de sécurité](docs/SECURITY.md) et le [journal des versions](CHANGELOG.md).

[Licence MIT](LICENSE)
