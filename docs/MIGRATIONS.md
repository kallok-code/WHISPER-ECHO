# Migration SQLite de WHISPER-ECHO

La RC4 introduit le **format SQLite 1**. Le numéro se lit avec `PRAGMA user_version`. Il évolue indépendamment de la version du logiciel.

| Format observé | Comportement à l’ouverture |
| --- | --- |
| 0, base vide | Création des tables et des index. |
| 0, structure WHISPER reconnue | Conversion des cinq tables historiques de la version 1.1.2 et prise en charge des ajouts de la RC3. |
| 1 | Contrôle des tables, colonnes et clés primaires attendues. Les échéances déjà traitées restent inchangées. |
| Version future ou structure incompatible | Refus d’ouverture et fermeture de la connexion. |

## Essai sur une copie

1. Conserver une sauvegarde cohérente avant le premier démarrage. Si le journal WAL est actif, copier uniquement le fichier principal pendant que le service écrit peut omettre des transactions.
2. Utiliser une copie isolée pour la répétition. Ouvrir cette copie avec `openStore(chemin, { plans })` depuis `src/store.mjs`. À défaut de catalogue explicite, la migration lit `config/plans.json`. Cette ouverture ne lance aucun serveur ni aucun envoi de webhook.
3. Vérifier `store.migration`. Les champs `from` et `to` indiquent les versions. Les champs `backfilled` et `fallback` comptent les échéances complétées et le sous-ensemble ayant nécessité le délai de repli. Comparer les totaux par clé et par mois dans `usage`, ainsi que les notifications, le journal administratif et les files de livraison.
4. Vérifier que `PRAGMA integrity_check` renvoie `ok` et que `PRAGMA foreign_key_check` ne renvoie aucune ligne. Fermer avec `store.close()`. Rouvrir la même copie et vérifier que les deux compteurs de migration valent zéro.

**Avant de lancer le service**, examiner les échéances reconstruites. La migration conserve les enregistrements. Au démarrage du moteur, la purge habituelle enlève les notifications déjà expirées et leurs livraisons associées. Elle conserve le décompte mensuel.

## Reconstitution des échéances

Une échéance explicite est conservée. Si la colonne historique `expires_at` manque, la migration l’ajoute. Une valeur nulle ou vide est calculée à partir de la date UTC de création de la notification. Chaque jour vaut 24 heures. La date de la migration ne sert jamais de point de départ.

- Le journal administratif fournit le dernier forfait enregistré au moment de la création par une action `create` ou `plan`. À défaut, le forfait antérieur au premier changement ultérieur est utilisé. Une rotation ou une révocation ne change pas cette sélection.
- Quand l’historique manque, la migration utilise le forfait enregistré pour la clé. Le compte administrateur utilise Premium. Le nombre de jours provient du catalogue fourni à la migration. Si le catalogue a changé depuis la création, la durée historique exacte peut être inconnue.
- Pour une clé absente ou un forfait inconnu, la migration retient le plus court délai entre sept jours et la rétention du forfait Free, depuis la création. Une date de création inutilisable interrompt la migration.

## Intégrité et reprise

Une transaction SQLite `BEGIN IMMEDIATE` regroupe la lecture du numéro de version, la mise à niveau du schéma, la reconstitution des échéances par lots de 256, le contrôle des références et le passage à la version 1. Le journal RC3 conserve ses identifiants lors de l’ajout du type d’action `rotate`. Les écritures concurrentes attendent la fin de la transaction dans la limite du délai SQLite configuré de trois secondes.

Si une étape échoue avant la validation, SQLite annule toute la transaction. Conserver la copie fautive pour le diagnostic. Corriger la cause sur une nouvelle copie et refaire les contrôles. Le retour à une ancienne version du logiciel passe par la sauvegarde antérieure. Modifier manuellement le numéro de version ne restaure pas une base.

## Vérification locale

Les tests créent leurs propres données temporaires. Les tests de livraison utilisent uniquement des récepteurs locaux.

```sh
node --test test/migrations.test.mjs test/quota-process.test.mjs test/delivery.test.mjs test/rotation.test.mjs test/admin-audit.test.mjs test/identity-refresh.test.mjs
```
