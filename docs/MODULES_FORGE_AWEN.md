# Modules FORGE AWEN — convention et guide

WHISPER-ECHO applique la convention **FORGE AWEN** : des modules autonomes, déclarés une seule fois, chargés dynamiquement, sans registre parallèle.

## Structure

```
modules/
  registry.json            ← schema forge-awen.modules.v1, liste de { id, path }
  adapters/
    _shared.mjs            ← helpers (validation légère, nettoyage) — pas un module
    hermes/
      module.json
      adapter.mjs
    cline/
    gps/
    telegram/
  chatbot/
    module.json
    chatbot.mjs
  joyaux-awen-primal/
    module.json
    joyaux.mjs
```

## `registry.json`

```json
{
  "schema": "forge-awen.modules.v1",
  "forge": "AWEN",
  "modules": [
    { "id": "adapter-hermes", "path": "adapters/hermes" },
    { "id": "adapter-cline", "path": "adapters/cline" },
    { "id": "adapter-gps", "path": "adapters/gps" },
    { "id": "adapter-telegram", "path": "adapters/telegram" },
    { "id": "chatbot-telegram-style", "path": "chatbot" },
    { "id": "joyaux-awen-primal", "path": "joyaux-awen-primal" }
  ]
}
```

## `module.json`

| Champ | Requis | Rôle |
| --- | --- | --- |
| `name` | oui | nom unique, identique au champ `name` du registre si ce dernier est présent |
| `version` | oui | SemVer (`1.0.0`) |
| `kind` | oui | `adapter`, `chatbot` ou `surface` (surface = logique pure exposée, ex. `joyaux-awen-primal`) |
| `entry` | oui | fichier ESM, **à l'intérieur** du dossier du module |
| `description` | non | texte court |
| `capabilities` | non | liste de chaînes (`ingest:gps`, …) |

Le chargeur (`src/modules.mjs`) refuse : chemin hors `modules/`, `module.json` absent, champ manquant, entrée hors dossier, kind inconnu, module sans fonction requise.

## Contrat d'un adaptateur

```js
export function normalize(payload) {
  // → { source, title, body, level, priority, deep_link, tags, data }
  // lève une erreur avec { name: 'AdapterError', status: 422, code: 'validation_error', field }
}
```

Servi par `POST /v1/ingest/<nom>` (auth, scope `notify:write`, `Idempotency-Key`). Exemple minimal de nouvel adaptateur :

```js
// modules/adapters/monflux/module.json
{ "name": "monflux", "version": "1.0.0", "kind": "adapter", "entry": "adapter.mjs" }

// modules/adapters/monflux/adapter.mjs
export function normalize(payload) {
  if (!payload || typeof payload.message !== 'string') {
    const e = new Error('message requis'); e.name='AdapterError'; e.status=422; e.code='validation_error'; e.field='message'; throw e
  }
  return { source: 'monflux', title: 'Mon flux', body: payload.message.slice(0, 4000), level: 'info', priority: 5,
           deep_link: null, tags: [], data: {} }
}
```

Puis ajoutez `{ "id": "adapter-monflux", "path": "adapters/monflux" }` à `registry.json` et un test dans `test/`. `npm run check` valide le registre.

## Contrat d'un chatbot

```js
export async function handleMessage(message, ctx) {
  // ctx : { version, now(), status(), stats(), list(query), find(prefix), create(input), update(id, patch) }
  return { reply: 'texte', kind: 'command' | 'text', data?: { notification } }
}
```

Un seul module chatbot est actif (le premier de kind `chatbot` ou de path `chatbot`). Les messages arrivent par `POST /v1/chat`, authentifiés par la clé de l'appelant : le chatbot hérite de son plan, de son quota et de son isolation.

## Modules livrés

| Module | Kind | Capacités | Fichier |
| --- | --- | --- | --- |
| hermes | adapter | `ingest:hermes` | `modules/adapters/hermes/adapter.mjs` |
| cline | adapter | `ingest:cline` | `modules/adapters/cline/adapter.mjs` |
| gps | adapter | `ingest:gps` | `modules/adapters/gps/adapter.mjs` |
| telegram | adapter | `ingest:telegram`, `telegram:sendMessage` | `modules/adapters/telegram/adapter.mjs` |
| telegram-chatbot | chatbot | `chat:commands`, `ui:telegram-style` | `modules/chatbot/chatbot.mjs` |
| joyaux-awen-primal | surface | `xp:paliers`, `xp:popup`, `awen:joyaux` | `modules/joyaux-awen-primal/joyaux.mjs` |

L’[observateur Hermes](../integrations/hermes/whisper-echo/) et le [pont de suivi](../modules/popup-awen-echo/README.md) sont facultatifs et distincts des six modules du registre.

## Règles

- Un module ne parle jamais à la base ni au réseau directement (sauf helper explicite `sendMessage` avec `fetch` injectable) : il normalise, le core décide (quota, SSE, webhooks).
- Aucun module ne crée de registre : `registry.json` est la seule liste.
- Déclarer les capacités ; ne jamais accorder une permission implicite.
- Tests obligatoires pour toute nouvelle entrée : `validateRegistry()` doit passer et le comportement doit être exercé par `npm test`.
