export function buildOpenApi(plans) {
  const planIds = Object.keys(plans.plans)
  const errorSchema = {
    type: 'object', required: ['error'],
    properties: { error: { type: 'object', required: ['code', 'message', 'request_id'], properties: {
      code: { type: 'string' }, message: { type: 'string' }, request_id: { type: 'string' },
      details: { type: 'object', additionalProperties: true }
    } } }
  }
  const notificationSchema = {
    type: 'object', required: ['id', 'source', 'title', 'level', 'created_at', 'read'],
    properties: {
      id: { type: 'string', examples: ['ntf_...'] },
      source: { type: 'string', examples: ['hermes', 'cline', 'gps', 'telegram'] },
      title: { type: 'string', maxLength: 120 },
      body: { type: 'string', maxLength: 4000 },
      level: { type: 'string', enum: ['info', 'success', 'warning', 'critical'] },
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
      source: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,31}$', default: 'api' },
      level: { type: 'string', enum: ['info', 'success', 'warning', 'critical'], default: 'info' },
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

  return {
    openapi: '3.1.0',
    info: {
      title: 'WHISPER-ECHO API',
      version: '1.1.1',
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
        NotificationInput: notificationInput,
        NotificationPatch: { type: 'object', properties: { read: { type: 'boolean' }, dismissed: { type: 'boolean' } } },
        NotificationList: { type: 'object', properties: {
          items: { type: 'array', items: ref('Notification') },
          next_cursor: { type: ['string', 'null'] }
        } },
        KeyCreate: { type: 'object', required: ['name'], properties: {
          name: { type: 'string', maxLength: 60 }, plan: { type: 'string', enum: planIds },
          scopes: { type: 'array', items: { type: 'string' } }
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
          period: { type: 'string' }, used: { type: 'integer' },
          limit: { type: ['integer', 'null'] }, remaining: { type: ['integer', 'null'] }, reset_at: { type: ['string', 'null'] }
        } },
        ChatRequest: { type: 'object', required: ['message'], properties: { message: { type: 'string', maxLength: 2000 } } },
        ChatResponse: { type: 'object', properties: {
          reply: { type: 'string' }, kind: { type: 'string' }, data: { type: 'object', additionalProperties: true }
        } },
        WebhookCreate: { type: 'object', required: ['url'], properties: {
          url: { type: 'string', format: 'uri' },
          events: { type: 'array', items: { type: 'string', enum: ['notification.created', 'notification.read', 'notification.dismissed', '*'] } },
          description: { type: 'string', maxLength: 120 }
        } }
      }
    },
    paths: {
      '/health': { get: { tags: ['Public'], summary: 'Santé du service', responses: { 200: jsonResp('OK', { type: 'object', additionalProperties: true }) } } },
      '/ready': { get: { tags: ['Public'], summary: 'Disponibilité (DB + modules)', responses: { 200: jsonResp('Prêt', { type: 'object', additionalProperties: true }) } } },
      '/openapi.json': { get: { tags: ['Public'], summary: 'Spécification OpenAPI 3.1', responses: { 200: jsonResp('OpenAPI', { type: 'object', additionalProperties: true }) } } },
      '/v1/plans': { get: { tags: ['Public'], summary: 'Catalogue marché des plans', responses: { 200: jsonResp('Plans', { type: 'object', additionalProperties: true }) } } },
      '/v1/me': { get: { tags: ['Admin'], security, summary: 'Identité de la clé et usage du mois', responses: { 200: jsonResp('Clé + usage', { type: 'object', additionalProperties: true }), 401: errResp('Clé absente ou invalide') } } },
      '/v1/usage': { get: { tags: ['Admin'], security, summary: 'Usage mensuel et quota', responses: { 200: jsonResp('Usage', ref('Usage')), 401: errResp('Non autorisé') } } },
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
        post: { tags: ['Notifications'], security, summary: 'Créer un écho', parameters: [
          { name: 'Idempotency-Key', in: 'header', schema: { type: 'string', maxLength: 100 } }
        ], requestBody: jsonBody(ref('NotificationInput')), responses: {
          201: jsonResp('Créé', ref('Notification')), 200: jsonResp('Rejoué (idempotence)', ref('Notification')),
          402: errResp('Quota atteint'), 422: errResp('Validation'), 429: errResp('Limite de débit')
        } }
      },
      '/v1/notifications/read-all': { post: { tags: ['Notifications'], security, summary: 'Tout marquer comme lu', responses: { 200: jsonResp('Comptes', { type: 'object', properties: { updated: { type: 'integer' } } }) } } },
      '/v1/notifications/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: { tags: ['Notifications'], security, summary: 'Lire un écho', responses: { 200: jsonResp('Notification', ref('Notification')), 404: errResp('Introuvable') } },
        patch: { tags: ['Notifications'], security, summary: 'Marquer lu / rejeter', requestBody: jsonBody(ref('NotificationPatch')), responses: { 200: jsonResp('Notification', ref('Notification')), 422: errResp('Validation') } },
        delete: { tags: ['Notifications'], security, summary: 'Rejeter (suppression douce)', responses: { 200: jsonResp('Notification', ref('Notification')) } }
      },
      '/v1/stream/ticket': { post: { tags: ['Stream'], security, summary: 'Obtenir un ticket SSE à usage unique (60 s)', responses: { 200: jsonResp('Ticket', { type: 'object', properties: { ticket: { type: 'string' }, expires_at: { type: 'string' }, ttl_s: { type: 'integer' } } }) } } },
      '/v1/stream': {
        get: { tags: ['Stream'], summary: 'Flux SSE temps réel', parameters: [{ name: 'ticket', in: 'query', required: true, schema: { type: 'string' } }], responses: {
          200: { description: 'text/event-stream', content: { 'text/event-stream': { schema: { type: 'string' } } } }, 401: errResp('Ticket invalide') } }
      },
      '/v1/ingest/{adapter}': {
        parameters: [{ name: 'adapter', in: 'path', required: true, schema: { type: 'string', enum: ['hermes', 'cline', 'gps', 'telegram'] } }],
        post: { tags: ['Modules'], security, summary: 'Ingérer via un module adaptateur FORGE AWEN', parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }],
          requestBody: jsonBody({ type: 'object', additionalProperties: true }), responses: {
            201: jsonResp('Créé', ref('Notification')), 404: errResp('Adaptateur inconnu'), 422: errResp('Adaptateur: payload invalide')
          } }
      },
      '/v1/chat': { post: { tags: ['Chat'], security, summary: 'Chatbot façon Telegram (/help, /list, /read, /echo…)', requestBody: jsonBody(ref('ChatRequest')), responses: { 200: jsonResp('Réponse', ref('ChatResponse')), 422: errResp('Validation') } } },
      '/v1/webhooks': {
        get: { tags: ['Webhooks'], security, summary: 'Lister les webhooks', responses: { 200: jsonResp('Liste', { type: 'array', items: { type: 'object', additionalProperties: true } }) } },
        post: { tags: ['Webhooks'], security, summary: 'Créer un webhook signé (Pro+)', requestBody: jsonBody(ref('WebhookCreate')), responses: {
          201: jsonResp('Créé (secret révélé une fois)', { type: 'object', additionalProperties: true }), 403: errResp('Fonction verrouillée par le plan') } }
      },
      '/v1/webhooks/{id}': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        delete: { tags: ['Webhooks'], security, summary: 'Supprimer un webhook', responses: { 200: jsonResp('Supprimé', { type: 'object', additionalProperties: true }), 404: errResp('Introuvable') } } },
      '/v1/hooks/telegram': { post: { tags: ['Hooks'], summary: 'Webhook Telegram (secret X-Telegram-Bot-Api-Secret-Token)',
        parameters: [{ name: 'X-Telegram-Bot-Api-Secret-Token', in: 'header', required: true, schema: { type: 'string' } }],
        requestBody: jsonBody({ type: 'object', additionalProperties: true }), responses: { 200: jsonResp('Traité', { type: 'object', additionalProperties: true }), 401: errResp('Secret invalide'), 503: errResp('Non configuré') } } },
      '/v1/admin/keys': {
        get: { tags: ['Admin'], security, summary: 'Lister les clés (admin)', responses: { 200: jsonResp('Clés', { type: 'object', additionalProperties: true }) } },
        post: { tags: ['Admin'], security, summary: 'Émettre une clé (admin)', requestBody: jsonBody(ref('KeyCreate')), responses: { 201: jsonResp('Clé + token (une fois)', ref('KeyIssued')) } }
      },
      '/v1/admin/keys/{id}/revoke': { post: { tags: ['Admin'], security, summary: 'Révoquer une clé', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: jsonResp('Révoquée', { type: 'object', additionalProperties: true }) } } },
      '/v1/admin/keys/{id}/plan': { post: { tags: ['Admin'], security, summary: 'Changer le plan (upgrade marché)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: jsonBody({ type: 'object', required: ['plan'], properties: { plan: { type: 'string', enum: planIds } } }), responses: { 200: jsonResp('Clé mise à jour', { type: 'object', additionalProperties: true }) } } }
    }
  }
}
