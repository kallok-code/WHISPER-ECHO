import { bad, clip, isObject } from '../_shared.mjs'

function senderName(from, chat) {
  if (isObject(from)) {
    const full = [from.first_name, from.last_name].filter(Boolean).join(' ').trim()
    if (full) return full
    if (typeof from.username === 'string' && from.username) return '@' + from.username
  }
  if (isObject(chat) && typeof chat.title === 'string' && chat.title) return chat.title
  return 'Telegram'
}

function messageBody(msg) {
  if (!isObject(msg)) return ''
  if (typeof msg.text === 'string' && msg.text.trim()) return msg.text
  if (typeof msg.caption === 'string' && msg.caption.trim()) return msg.caption
  if (isObject(msg.location)) return `Position ${msg.location.latitude}, ${msg.location.longitude}`
  if (Array.isArray(msg.photo) && msg.photo.length) return '[photo]'
  if (msg.document) return '[document]'
  if (msg.voice) return '[voice]'
  if (msg.sticker) return '[sticker]'
  if (msg.video) return '[video]'
  if (msg.contact) return '[contact]'
  return ''
}

// Normalise un objet Update officiel du Bot API (au plus un champ hors update_id).
export function normalize(payload) {
  if (!isObject(payload)) throw bad('body', 'objet Update Telegram attendu')
  const updateId = Number.isInteger(payload.update_id) ? payload.update_id : null

  if (isObject(payload.callback_query)) {
    const q = payload.callback_query
    const from = q.from || {}
    const sender = senderName(from, q.message?.chat)
    const data = typeof q.data === 'string' ? q.data : ''
    return {
      source: 'telegram',
      title: clip(`Telegram · ${sender}`, 120),
      body: clip(`Bouton : ${data || '(sans données)'}`, 4000),
      level: 'info',
      priority: 5,
      deep_link: null,
      tags: ['telegram', 'callback'],
      data: {
        update_id: updateId, kind: 'callback_query', callback_id: q.id ?? null,
        from_id: from.id ?? null, username: from.username ?? null,
        chat_id: q.message?.chat?.id ?? null, message_id: q.message?.message_id ?? null
      }
    }
  }

  const kinds = ['message', 'edited_message', 'channel_post', 'edited_channel_post']
  const kind = kinds.find(k => isObject(payload[k]))
  if (!kind) throw bad('update', 'type d’update non pris en charge (message, edited_message, channel_post, callback_query)')
  const msg = payload[kind]
  const chat = isObject(msg.chat) ? msg.chat : {}
  const from = isObject(msg.from) ? msg.from : {}
  const sender = senderName(from, chat)
  const body = messageBody(msg)
  const missing = body ? '' : '[message sans texte]'
  return {
    source: 'telegram',
    title: clip(`Telegram · ${sender}`, 120),
    body: clip(body || missing, 4000),
    level: 'info',
    priority: 5,
    deep_link: null,
    tags: ['telegram', kind],
    data: {
      update_id: updateId,
      kind,
      chat_id: chat.id ?? null,
      chat_type: chat.type ?? null,
      chat_title: chat.title ?? null,
      message_id: msg.message_id ?? null,
      from_id: from.id ?? null,
      username: from.username ?? null,
      date: msg.date ?? null
    }
  }
}

// Envoi optionnel (sortant) via le Bot API. Le token reste côté serveur, jamais dans le dépôt.
export async function sendMessage({ token, chatId, text, parseMode = undefined, disableNotification = false, fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  if (!token) throw bad('token', 'token de bot requis')
  if (chatId === undefined || chatId === null) throw bad('chat_id', 'chat_id requis')
  if (typeof text !== 'string' || !text.trim()) throw bad('text', 'texte requis')
  if (text.length > 4096) throw bad('text', '≤ 4096 caractères (limite Telegram)')
  const body = { chat_id: chatId, text, disable_notification: disableNotification }
  if (parseMode) body.parse_mode = parseMode
  const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const parsed = await response.json().catch(() => null)
  if (!response.ok || !parsed?.ok) {
    throw new Error(`Telegram sendMessage a échoué (${response.status})`)
  }
  return parsed.result
}
