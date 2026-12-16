# Sauvegarde et reprise locales

Utilise Node.js 24 ou plus récent, depuis la racine du projet. Prépare deux dossiers locaux privés, ici `archives` et `reprise`, sur un système de fichiers qui accepte les liens physiques, par exemple NTFS. Réserve le dossier de reprise à cette opération. Vérifie les permissions du dossier, surtout sous Windows.

## Capturer une sauvegarde

```sh
node --no-warnings src/recovery.mjs backup data/whisper.db archives/instantane.db
node --no-warnings src/recovery.mjs verify archives/instantane.db
```

Si `WHISPER_DB` ou `WHISPER_DATA_DIR` est personnalisé, fournis explicitement le chemin de la base. La commande lit une vue SQLite cohérente, y compris les transactions validées dans le WAL. Les écritures en cours et celles validées après la prise de vue sont exclues. La source peut rester ouverte. Prévois assez d’espace pour la copie et la croissance éventuelle du WAL pendant la lecture.

**L’archive brute contient des données privées, des secrets de webhooks et des identifiants encore valides.** Elle est autonome et sans chiffrement intégré. Protège-la sur un volume chiffré, en dehors du dépôt. N’ouvre jamais cette archive avec le serveur. La configuration externe et la clé administratrice de `data/admin.key` ne font pas partie de la base SQLite.

## Restaurer en quarantaine

```sh
node --no-warnings src/recovery.mjs restore archives/instantane.db reprise/whisper.db
node --no-warnings src/recovery.mjs verify reprise/whisper.db
```

Utilise une archive de provenance vérifiée. L’outil contrôle la structure attendue, les formats SQLite WHISPER 0 et 1, `integrity_check` et `foreign_key_check`. Ces contrôles ne garantissent ni l’authenticité du fichier ni la validité métier de chaque enregistrement.

La quarantaine s’applique toujours à la nouvelle copie, dans une transaction. Elle révoque les clés applicatives, supprime les anciennes clés en période de grâce, désactive les webhooks et vide les deux files de livraison, y compris les échecs. Les envois interrompus passent à `unknown`. Vérifie leur réception avec le destinataire avant tout nouvel envoi. L’historique des notifications reste consultable par l’administration. Les nouveaux utilisateurs ont une boîte distincte. Protège aussi la copie restaurée, qui conserve les secrets des webhooks inactifs.

La commande ne démarre aucun service. Vérifie `quarantined: true` dans le résultat de `restore` et conserve les compteurs. La commande `verify` seule ne certifie pas la quarantaine. Avant une remise en service manuelle, garde l’ancienne instance à l’écart, choisis le dossier de reprise comme `WHISPER_DATA_DIR`, contrôle toute surcharge `WHISPER_DB`, utilise une nouvelle clé administratrice et laisse les destinations webhook désactivées. Le premier démarrage migre une copie historique de format 0. Vérifie l’historique, puis crée de nouvelles clés limitées aux droits nécessaires et renouvelle les secrets de livraison.

## Erreurs et reprise après interruption

Les deux opérations exigent un nom neuf, sans fichier compagnon `-wal`, `-shm` ou `-journal` existant. L’outil ferme et rouvre la copie temporaire pour la contrôler avant de créer le lien physique final. Il refuse tout écrasement, même si un autre processus vient de créer le fichier cible.

La CLI écrit un résultat JSON sans chemin ni contenu privé. Le code de sortie vaut 0 en cas de succès et 1 en cas de refus. Après une interruption ou une erreur `staging_cleanup_failed`, la cible peut déjà exister. Inspecte le dossier et protège les répertoires temporaires `.whisper-copy-*`. En l’absence de confirmation de quarantaine, garde la cible isolée et restaure depuis l’archive vers un autre nom neuf.

## Intégration locale

Le module `src/recovery.mjs` expose `verifyDatabase(source)` en mode synchrone, ainsi que `await backupDatabase(source, destination)` et `await restoreDatabase(source, destination)`. Les arguments sont des chemins locaux. Les erreurs portent un champ `code` sans données privées.

```sh
node --test test/recovery.test.mjs
```
