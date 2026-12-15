# Journal des requêtes HTTP

Le journal est désactivé par défaut. Pour l’activer au démarrage, lancer cette commande à la racine du projet.

```sh
WHISPER_REQUEST_LOG=1 node src/cli.mjs
```

La première ligne de sortie standard décrit le démarrage et peut contenir des chemins locaux. Pour isoler les requêtes, sélectionner les objets JSON dont le champ `event` vaut `http_request`. Voici un exemple fictif.

```json
{"event":"http_request","at":"2026-12-15T15:20:00.000Z","request_id":"32215203-3961-422a-91ac-6db57e4494bd","method":"GET","route":"/v1/notifications/{id}","status":200,"duration_ms":3.417,"aborted":false}
```

## Retrouver une requête

Relever `X-Request-Id` dans la réponse et rechercher cette valeur exacte dans `request_id`. Le serveur génère cet identifiant. Il ignore la valeur éventuellement proposée par le client. Pour une modification de clé enregistrée, le même identifiant figure dans le [journal administratif](OPERATIONS.md#journal-administratif).

| Champ | Interprétation |
| --- | --- |
| `at` | Instant de fin ou de fermeture, en UTC. |
| `method` | Méthode HTTP connue, sinon `OTHER`. |
| `route` | Chemin fixe ou modèle avec `{id}` ou `{adapter}`. Un chemin non reconnu donne `unknown`. |
| `status` | Statut HTTP envoyé, ou `null` si la connexion a fermé avant les en-têtes. |
| `duration_ms` | Durée mesurée par une horloge monotone, depuis l’entrée dans le gestionnaire jusqu’à la fin ou la fermeture. |
| `aborted` | Vrai si la réponse a été interrompue avant sa fin. Le journal seul ne permet pas d’en déterminer la cause. |

Un flux SSE génère une seule entrée à sa fermeture. Sa durée mesure la vie du flux. Un client qui ferme son onglet peut produire `status: 200` et `aborted: true`. Une fin normale indique que Node a remis la réponse au système, sans garantir sa lecture par le client. Les connexions rejetées avant le gestionnaire HTTP échappent à cette mesure.

## Intégration et confidentialité

Le serveur embarqué accepte une fonction qui reçoit uniquement l’objet de journal.

```js
const app = createWhisperServer(core, {
  requestLog: entry => console.log(JSON.stringify(entry))
})
```

Les entrées excluent les adresses IP, les en-têtes, les arguments d’URL, les identifiants fournis dans les chemins, les corps et les messages d’erreur. Les autres sorties du processus et les journaux d’un éventuel mandataire ont leurs propres règles. Limiter l’accès aux traces et fixer leur durée de conservation dans le collecteur.

Le serveur ignore les exceptions et les rejets de promesse du collecteur. Une entrée peut donc être perdue. Il n’y a ni reprise ni stockage SQLite de ces traces HTTP. Préférer un collecteur rapide, car une fonction synchrone lente peut retarder les requêtes suivantes.

Pour vérifier localement le contrat, exécuter `node --test test/request-log.test.mjs`.
