# Essai d’endurance locale

Depuis la racine de WHISPER-ECHO, utiliser Node.js 24 ou plus récent. Choisir une commande par exécution.

| Commande | Objet |
| --- | --- |
| `node scripts/qa-endurance.mjs --targets` | Afficher les seuils sans lancer le serveur |
| `node scripts/qa-endurance.mjs --smoke` | Vérifier le banc pendant 5 s, soit 20 cycles |
| `node scripts/qa-endurance.mjs` | Maintenir la charge pendant 90 s, soit 360 cycles |

Le script écrit une ligne JSON `targets` avant le démarrage puis une ligne `result` à la fin de l’essai. Garder les deux avec la révision testée. Un résultat exploitable exige un code de sortie nul, `cleanup: true` et le statut du mode choisi. `PASS_SMOKE` concerne uniquement la vérification courte. `PASS_LOCAL` correspond au parcours de 90 s.

## Charge et seuils

Une seule instance écoute sur un port libre de `127.0.0.1`. Le banc crée une base SQLite temporaire et une clé Premium synthétique limitée à la lecture, à l’écriture et au flux. Aucun webhook externe, compte client ou paiement n’intervient.

Chaque cycle démarre à 250 ms d’intervalle et enchaîne trois opérations HTTP. Une création doit renvoyer 201, son rejeu 200 avec le même identifiant et l’en-tête de rejeu, puis une lecture doit restituer le bon contenu. Le banc contrôle les identifiants et leur ordre sur une connexion SSE. Il compare le nombre de notifications et la consommation mensuelle au nombre de créations. Il révoque la clé et vérifie la fermeture du flux. L’essai complet prévoit 1 080 requêtes de charge, plus le ticket, l’ouverture du flux et deux contrôles finaux.

| Mesure | Seuil local |
| --- | --- |
| Erreur, perte, doublon ou désordre | Aucun |
| Retard au début d’un cycle | 500 ms au maximum |
| Création, rejeu et lecture, chacun séparément | p95 ≤ 100 ms et p99 ≤ 250 ms |
| Départ du cycle jusqu’à réception de l’événement SSE | p95 ≤ 150 ms et p99 ≤ 500 ms |
| Mémoire résidente échantillonnée du processus | 256 Mio au maximum |
| Temps processeur moyen du processus | 80 % d’un cœur au maximum |

Les centiles utilisent le rang supérieur, sur l’horloge monotone. Pour HTTP, la mesure comprend la lecture et le décodage JSON. Le processeur inclut les temps utilisateur et système du client et du serveur dans le même processus. La mémoire est relevée au début, après chaque cycle et à la fin. Des pointes entre deux relevés peuvent échapper à la mesure.

## Arrêt et interprétation

Chaque requête JSON dispose de 3 s. Le contrôleur interrompt le travailleur à 100 s, ou 15 s en mode court, démarrage inclus. Utiliser Ctrl+C pour interrompre l’essai. Après la fin du travailleur, le contrôleur supprime uniquement son répertoire temporaire et vérifie son absence. Une interruption forcée du processus entier peut empêcher cette vérification. En cas d’échec, consulter `failureStage` et, si disponible, `failedLimits`.

Cet essai mesure une charge séquentielle locale de quatre créations par seconde. Il ne qualifie ni une forte concurrence, ni plusieurs serveurs, ni la stabilité sur plusieurs jours. Il ne permet pas de garantir la disponibilité ou le débit maximal du catalogue.
