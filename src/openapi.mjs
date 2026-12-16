import { VERSION } from './core.mjs'
import { validateRegistry } from './modules.mjs'
import { ALL_SCOPES } from './plans.mjs'
import { LEVELS, SOURCE_RE, WEBHOOK_EVENTS } from './validate.mjs'

export function buildOpenApi(plans, modules = validateRegistry()) {
  const planIds = Object.keys(plans.plans)
  const adapters = modules.filter(m => m.kind === 'adapter').map(m => m.name)
  const errorSchema = {
    type: 'object', required: ['error'],
    properties: { error: { type: 'object', required: ['code', 'message', 'request_id'], properties: {
      code: { type: 'string' }, message: { type: 'string' }, request_id: { type: 'string' },
      details: { oneOf: [
        { type: 'object', additionalProperties: true },
        { type: 'array', items: {
          type: 'object', required: ['field', 'issue'],
          properties: { field: { type: 'string' }, issue: { type: 'string' } }
        } }
      ] }
    } } }
  }
  const notificationSchema = {
    type: 'object', required: ['id', 'source', 'title', 'level', 'created_at', 'read'],
    properties: {
      id: { type: 'string', examples: ['ntf_...'] },
      source: { type: 'string', pattern: SOURCE_RE.source, examples: ['api', ...adapters] },
      title: { type: 'string', maxLength: 120 },
      body: { type: 'string', maxLength: 4000 },
      level: { type: 'string', enum: LEVELS },
      priority: { type: 'integer', minimum: 1, maximum: 9 },
      deep_link: { type: ['string', 'null'], format: 'uri' },
      tags: { type: 'array', items: { type: 'string' } },
      data: { type: 'object', additionalProperties: true },
      created_at: { type: 'string', format: 'date-time' },
      read: { type: 'boolean' },
      read_at: { type: ['string', 'null'], format: 'date-time' },
      dismissed_at: { type: ['string', 'null'], format: 'date-time' },
      expires_at: { type: ['string', 'null'], format: 'date-time' }
    }
  }
  const notificationInput = {
    type: 'object', required: ['title'],
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 120 },
      body: { type: 'string', maxLength: 4000 },
      source: { type: 'string', pattern: SOURCE_RE.source, default: 'api' },
      level: { type: 'string', enum: LEVELS, default: 'info' },
      priority: { type: 'integer', minimum: 1, maximum: 9, default: 5 },
      deep_link: { type: 'string', format: 'uri', maxLength: 2048 },
      tags: { type: 'array', items: { type: 'string', maxLength: 32 } },
      data: { type: 'object', additionalProperties: true },
      expires_at: { type: 'string', format: 'date-time' }
    }
  }
  const ref = name => ({ $ref: `#/components/schemas/${name}` })
  const jsonBody = schema => ({ required: true, content: { 'application/json': { schema } } })
  const jsonResp = (description, schema) => ({ description, content: { 'application/json': { schema } } })
  const errResp = description => ({ description, content: { 'application/json': { schema: ref('Error') } } })
  const security = [{ bearerAuth: [] }, { apiKeyHeader: [] }]
  const idempotency = {
    name: 'Idempotency-Key', in: 'header', schema: { type: 'string', minLength: 1, maxLength: 100 },
    description: 'Identifiant partagé par les deux routes d’écriture pour une même clé API. Tant que la notification est conservée, le rejeu ne consomme pas de seconde unité de quota.'
  }
  const created = {
    201: { ...jsonResp('Créé', ref('Notification')), headers: {
      Location: { schema: { type: 'string', format: 'uri-reference' } }
    } },
    200: { ...jsonResp('Rejeu par Idempotency-Key. Avec notify:read ou les droits administrateur, la notification complète est renvoyée. Avec le seul droit d’écriture, la réponse contient uniquement id.', {
      oneOf: [ref('Notification'), ref('NotificationId')]
    }), headers: {
      'Idempotent-Replayed': { schema: { type: 'string', const: 'true' } }
    } },
    400: errResp('JSON invalide'), 401: errResp('Clé absente ou invalide'),
    402: errResp('Quota atteint'), 403: errResp('Accès refusé'), 413: errResp('Corps trop grand'),
    415: errResp('Type de contenu non accepté'), 422: errResp('Validation'), 429: errResp('Limite de débit')
  }

  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'WHISPER-ECHO API',
      version: VERSION,
      description: 'API marché premium pour échos de notification : Hermes, Cline, GPS, Telegram, chatbot et surfaces glassmorphism. Écho flash + brouillard discret, SSE, webhooks signés, quotas par plan.',
      license: { name: 'MIT' }
    },
    servers: [{ url: 'http://127.0.0.1:8788', description: 'Poste local (défaut)' }],
    tags: [
      { name: 'Public' }, { name: 'Notifications' }, { name: 'Stream' },
      { name: 'Modules' }, { name: 'Chat' }, { name: 'Webhooks' }, { name: 'Admin' }, { name: 'Hooks' }
    ],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'Clé API `wsk_…` ou clé admin `wadm_…`' },
        apiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key' }
      },
      schemas: {
        Error: errorSchema,
        Notification: notificationSchema,
        NotificationId: {
          type: 'object', required: ['id'], additionalProperties: false,
          properties: { id: notificationSchema.properties.id }
        },
        NotificationInput: notificationInput,
        NotificationPatch: { type: 'object', anyOf: [{ required: ['read'] }, { required: ['dismissed'] }],
          properties: { read: { type: 'boolean' }, dismissed: { type: 'boolean' } } },
        NotificationList: { type: 'object', properties: {
          items: { type: 'array', items: ref('Notification') },
          count: { type: 'integer', minimum: 0 },
          next_cursor: { type: ['string', 'null'] }
        } },
        KeyCreate: { type: 'object', required: ['name'], properties: {
          name: { type: 'string', minLength: 1, maxLength: 60 }, plan: { type: 'string', enum: planIds },
          scopes: { type: 'array', minItems: 1, items: { type: 'string', enum: ALL_SCOPES } }
        } },
        KeyIssued: { type: 'object', properties: {
          token: { type: 'string', description: 'Révélé une seule fois' }, key: { type: 'object', additionalProperties: true }
        } },
        Plan: { type: 'object', properties: {
          id: { type: 'string' }, label: { type: 'string' }, price_cad_month: { type: 'number' },
          quota_month: { type: 'integer' }, rate_per_minute: { type: 'integer' },
          retention_days: { type: 'integer' }, sla: { type: 'string' }, features: { type: 'object', additionalProperties: true }
        } },
        Usage: { type: 'object', properties: {
          period: { type: 'string' }, used: { type: 'integer' }, unlimited: { type: 'boolean' },
          limit: { type: ['integer', 'null'] }, remaining: { type: ['integer', 'null'] }, reset_at: { type: ['string', 'null'] }
        } },
        ChatRequest: { type: 'object', required: ['message'], properties: { message: { type: 'string', maxLength: 2000 } } },
        ChatResponse: { type: 'object', properties: {
          reply: { type: 'string' }, kind: { type: 'string' }, data: { type: 'object', additionalProperties: true }
        } },
        WebhookCreate: { type: 'object', required: ['url'], properties: {
          url: {
            type: 'string', format: 'uri', maxLength: 2048,
            pattern: '^https://[A-Za-z0-9.-]+(?::443)?(?:/[^?#@\\s\\\\]*)?$',
            description: 'Destination HTTPS exacte autorisée par le serveur, port 443 et chemin compris. Le nom DNS doit être public. Identifiants, paramètres et fragments interdits. Aucune redirection suivie.'
          },
          events: { type: 'array', minItems: 1, items: { type: 'string', enum: WEBHOOK_EVENTS } },
          description: { type: 'string', maxLength: 120 }
        } }
      }
    },
    paths: {
      '/health': { get: { tags: ['Public'], summary: 'Santé du service', responses: { 200: jsonResp('OK', { type: 'object', additionalProperties: true }) } } },
      '/ready': { get: { tags: ['Public'], summary: 'Disponibilité (DB + modules)', responses: { 200: jsonResp('Prêt', { type: 'object', additionalProperties: true }) } } },
      '/openapi.json': { get: { tags: ['Public'], summary: 'Spécification OpenAPI 3.1', responses: { 200: jsonResp('OpenAPI', { type: 'object', additionalProperties: true }) } } },
      '/v1/plans': { get: { tags: ['Public'], summary: 'Catalogue marché des plans', responses: { 200: jsonResp('Plans', { type: 'object', additionalProperties: true }) } } },
      '/v1/me': { get: { tags: ['Admin'], security, summary: 'Identité de la clé et consommation si notify:read', responses: { 200: jsonResp('Clé, avec consommation si lecture autorisée', { type: 'object', additionalProperties: true }), 401: errResp('Clé absente ou invalide') } } },
      '/v1/usage': { get: { tags: ['Admin'], security, summary: 'Usage mensuel et quota (notify:read)', responses: { 403: errResp('Lecture requise'), 200: jsonResp('Usage', ref('Usage')), 401: errResp('Non autorisé') } } },
      '/v1/stats': { get: { tags: ['Notifications'], security, summary: 'Comptes par source et par niveau', responses: { 200: jsonResp('Stats', { type: 'object', additionalProperties: true }) } } },
      '/v1/notifications': {
        get: { tags: ['Notifications'], security, summary: 'Lister les échos', parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
          { name: 'cursor', in: 'query', schema: { type: 'string' } },
          { name: 'source', in: 'query', schema: { type: 'string' } },
          { name: 'level', in: 'query', schema: { type: 'string' } },
          { name: 'unread', in: 'query', schema: { type: 'string', enum: ['1', 'true', '0', 'false'] } },
          { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } }
        ], responses: { 200: jsonResp('Page de notifications', ref('NotificationList')), 401: errResp('Non autorisé'), 429: errResp('Limite de débit') } },
        post: { tags: ['Notifications'], security, summary: 'Créer un écho', parameters: [idempotency],
          requestBody: jsonBody(ref('NotificationInput')), responses: created }
      },
      '/v1/notifications/read-all': { post: { tags: ['Notifications'], security, summary: 'Tout marquer comme lu', responses: { 200: jsonResp('Comptes', { type: 'object', properties: { updated: { type: 'integer' } } }) } } },
      '/v1/notifications/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: { tags: ['Notifications'], security, summary: 'Lire un écho', responses: { 200: jsonResp('Notification', ref('Notification')), 404: errResp('Introuvable') } },
        patch: { tags: ['Notifications'], security, summary: 'Marquer lu / rejeter', requestBody: jsonBody(ref('NotificationPatch')), responses: { 200: jsonResp('Notification', ref('Notification')), 404: errResp('Notification introuvable'), 422: errResp('Validation') } },
        delete: { tags: ['Notifications'], security, summary: 'Rejeter (suppression douce)', responses: { 200: jsonResp('Notification', ref('Notification')), 404: errResp('Notification introuvable') } }
      },
      '/v1/stream/ticket': { post: { tags: ['Stream'], security, summary: 'Obtenir un ticket SSE à usage unique (60 s)', responses: {
        201: jsonResp('Ticket', { type: 'object', required: ['ticket', 'expires_at', 'ttl_s'], properties: {
          ticket: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, ttl_s: { type: 'integer', const: 60 }
        } }),
        401: errResp('Clé absente ou invalide'), 403: errResp('Accès refusé'), 429: errResp('Limite de débit')
      } } },
      '/v1/stream': {
        get: { tags: ['Stream'], summary: 'Flux SSE temps réel', parameters: [{ name: 'ticket', in: 'query', required: true, schema: { type: 'string' } }], responses: {
          200: { description: 'text/event-stream', content: { 'text/event-stream': { schema: { type: 'string' } } } }, 401: errResp('Ticket invalide') } }
      },
      '/v1/ingest/{adapter}': {
        parameters: [{ name: 'adapter', in: 'path', required: true, schema: { type: 'string', enum: adapters } }],
        post: { tags: ['Modules'], security, summary: 'Ingérer via un module adaptateur FORGE AWEN', parameters: [idempotency],
          requestBody: jsonBody({ type: 'object', additionalProperties: true }), responses: {
            ...created, 404: errResp('Adaptateur inconnu')
          } }
      },
      '/v1/chat': { post: { tags: ['Chat'], security, summary: 'Chatbot façon Telegram (/help, /list, /read, /echo…)', requestBody: jsonBody(ref('ChatRequest')), responses: { 200: jsonResp('Réponse', ref('ChatResponse')), 422: errResp('Validation') } } },
      '/v1/webhooks': {
        get: { tags: ['Webhooks'], security, summary: 'Lister les webhooks', responses: { 200: jsonResp('Liste', { type: 'array', items: { type: 'object', additionalProperties: true } }) } },
        post: { tags: ['Webhooks'], security, summary: 'Créer un webhook signé (Pro+)', requestBody: jsonBody(ref('WebhookCreate')), responses: {
          201: jsonResp('Créé (secret révélé une fois)', { type: 'object', additionalProperties: true }),
          403: errResp('Plan ou droit insuffisant'), 422: errResp('Destination non autorisée ou données invalides') } }
      },
      '/v1/webhooks/{id}': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        delete: { tags: ['Webhooks'], security, summary: 'Supprimer un webhook', responses: { 200: jsonResp('Supprimé', { type: 'object', additionalProperties: true }), 404: errResp('Introuvable') } } },
      '/v1/hooks/telegram': { post: { tags: ['Hooks'], summary: 'Webhook Telegram (secret X-Telegram-Bot-Api-Secret-Token)',
        parameters: [{ name: 'X-Telegram-Bot-Api-Secret-Token', in: 'header', required: true, schema: { type: 'string' } }],
        requestBody: jsonBody({ type: 'object', additionalProperties: true }), responses: {
          200: jsonResp('Traité ou ignoré', { type: 'object', additionalProperties: true }),
          401: errResp('Secret invalide'), 402: errResp('Quota mensuel de la clé atteint'),
          422: errResp('Notification invalide'),
          429: errResp('Limite de débit atteinte avant authentification ou pour la clé associée'),
          503: errResp('Récepteur Telegram indisponible ou mal configuré')
        } } },
      '/v1/admin/keys': {
        get: { tags: ['Admin'], security, summary: 'Lister les clés (admin)', responses: { 200: jsonResp('Clés', { type: 'object', additionalProperties: true }) } },
        post: { tags: ['Admin'], security, summary: 'Émettre une clé (admin)', requestBody: jsonBody(ref('KeyCreate')), responses: { 201: jsonResp('Clé + token (une fois)', ref('KeyIssued')) } }
      },
      '/v1/admin/keys/{id}/rotate': { post: {
        tags:['Admin'], security, summary:'Remplacer le secret de la clé en conservant le compte',
        parameters:[{name:'id', in:'path', required:true, schema:{type:'string'}}],
        requestBody:jsonBody({type:'object', additionalProperties:false,
          properties:{grace_seconds:{type:'integer', minimum:0, maximum:300, default:0}}}),
        responses:{
          200:jsonResp('Nouveau secret présenté une seule fois. Les flux existants se ferment.', {
            type:'object',required:['token','previous_valid_until'],properties:{
              token:{type:'string'}, previous_valid_until:{type:['string','null'],format:'date-time'}
            }}),
          401:errResp('Clé invalide'), 403:errResp('Administration requise'), 404:errResp('Clé inconnue'),
          409:errResp('Clé déjà révoquée'), 422:errResp('Délai incorrect')
        }
      } },
      '/v1/admin/keys/{id}/revoke': { post: { tags: ['Admin'], security, summary: 'Révoquer une clé', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: jsonResp('Révoquée', { type: 'object', additionalProperties: true }) } } },
      '/v1/admin/keys/{id}/plan': { post: { tags: ['Admin'], security, summary: 'Changer le plan (upgrade marché)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: jsonBody({ type: 'object', required: ['plan'], properties: { plan: { type: 'string', enum: planIds } } }), responses: { 200: jsonResp('Clé mise à jour', { type: 'object', additionalProperties: true }) } } }
    }
  }
  if (!adapters.length) delete spec.paths['/v1/ingest/{adapter}']
  for (const item of Object.values(spec.paths)) {
    for (const op of Object.values(item)) {
      if (!op.responses) continue
      if (op.security) {
        op.responses[401] ??= errResp('Clé absente, invalide ou révoquée')
        op.responses[403] ??= errResp('Portée ou autorisation requise')
        op.responses[429] ??= errResp('Débit dépassé')
      }
      if (op.requestBody) {
        op.responses[400] ??= errResp('JSON invalide')
        op.responses[413] ??= errResp('Corps trop grand')
        op.responses[415] ??= errResp('Type de contenu non accepté')
        op.responses[422] ??= errResp('Données invalides')
      }
      if (op.responses[429]) op.responses[429].headers = {
        'Retry-After': { description: 'Délai en secondes avant la prochaine tentative', schema: { type: 'integer', minimum: 1 } }
      }
    }
  }
  return spec
}
