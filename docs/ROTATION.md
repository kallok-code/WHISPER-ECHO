# Rotation des clés applicatives

Une rotation remplace le secret d’une clé applicative active. L’identifiant du compte reste le même, ainsi que son plan, ses droits, sa consommation, ses notifications et ses clés d’idempotence. La clé d’administration est distincte.

## Procédure

1. Depuis un client d’administration local, appeler `POST /v1/admin/keys/{id}/rotate` avec un corps JSON `{}` pour couper immédiatement l’ancien accès. Pour une transition planifiée, envoyer par exemple `{"grace_seconds":30}`. Ce champ accepte un entier de 0 à 300 secondes. Choisir zéro en cas de secret compromis.
2. La réponse HTTP 200 contient le nouveau `token`. Le transférer directement dans le stockage protégé du client. Éviter les journaux, captures et historiques de terminal. Le serveur ne permet pas de relire le secret.
3. Avec le nouveau secret, vérifier `GET /v1/me`, l’identifiant attendu, les portées et la consommation. Pour les clients de flux, demander un nouveau ticket. Mettre à jour chaque client avant la date `previous_valid_until` indiquée en UTC. Une valeur `null` signifie une coupure immédiate.
4. À l’échéance, confirmer que l’ancienne clé reçoit HTTP 401 et que la nouvelle fonctionne toujours. Pour couper les deux accès, utiliser `POST /v1/admin/keys/{id}/revoke`.

Pendant la grâce, le secret précédent utilise les droits courants de la même identité. Les appels d’écriture autorisés consomment le même quota. Un ancien secret ne permet plus d’émettre de ticket de flux et reçoit `403 key_rotated` pour cette opération. Une rotation invalide les tickets et ferme les flux existants dans le processus concerné. Vérifier séparément les autres instances.

## Reprise après interruption

**Chaque rotation réussie génère un nouveau secret.** Un deuxième appel remplace la grâce précédente. Seul le secret immédiatement antérieur peut encore fonctionner. Éviter tout rejeu automatique après une interruption. Si le résultat reste inconnu, comparer le préfixe actuel dans la liste administrative et consulter le journal local. Si la rotation a abouti et que le nouveau secret est perdu, effectuer une autre rotation explicite avec une grâce nulle et reconfigurer les clients.

Une révocation répétée conserve l’état révoqué. Tant qu’une notification est valide, son rejeu avec la même valeur `Idempotency-Key` après rotation retrouve la notification initiale sans nouvelle consommation.

## Refus et stockage

| Réponse | Situation |
| --- | --- |
| 401 | Authentification absente ou invalide |
| 403 `admin_required` | Une clé applicative demande la rotation |
| 404 `not_found` | Identifiant de clé inconnu |
| 409 `key_revoked` | La clé cible est déjà révoquée |
| 422 `validation_error` | Délai non entier ou hors limites |

La transaction SQLite modifie uniquement le préfixe et l’empreinte dans `api_keys`, remplace la grâce et consigne la rotation dans `admin_audit`. Si le journal échoue, SQLite annule ces changements ensemble. La table `api_key_grace` contient au plus une ligne par identité, avec l’identifiant, le préfixe précédent, l’empreinte SHA-256 précédente et l’échéance. L’ancien secret cesse de fonctionner dès l’échéance, même avant la purge physique. Une sauvegarde plus ancienne peut rétablir des secrets remplacés. Contrôler les accès avant de remettre une copie restaurée en service.

## Vérification locale

Exécuter `node --test test/rotation.test.mjs` à la racine. Les tests utilisent SQLite en mémoire, une horloge contrôlée pour les échéances et une API sur la boucle locale. Ils ne valident pas la distribution des nouveaux secrets aux clients externes.
