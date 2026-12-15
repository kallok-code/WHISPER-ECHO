const HELP = [
  'WHISPER-ECHO · bot',
  '/help — cette aide',
  '/status — plan, quota, non-lus',
  '/list [n] — dernières notifications',
  '/read <id> — marquer une notification lue',
  '/echo <texte> — créer un écho (source chat)',
  '/stats — comptes par source et par niveau'
].join('\n')

function fmtDate(iso) {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    return d.toLocaleTimeString('fr-CA', { hour: '2-digit', minute: '2-digit', hour12: false })
  } catch { return iso }
}

export async function handleMessage(message, ctx) {
  const text = String(message || '').trim()
  if (!text) return { reply: 'Message vide.', kind: 'text' }
  if (!text.startsWith('/')) {
    return {
      reply: 'Je suis le bot WHISPER-ECHO. Écris /help pour la liste des commandes.',
      kind: 'text'
    }
  }
  const firstSpace = text.search(/\s/)
  const cmd = (firstSpace === -1 ? text : text.slice(0, firstSpace)).toLowerCase()
  const args = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim()

  if (cmd === '/start' || cmd === '/help') {
    return { reply: HELP, kind: 'command' }
  }
  if (cmd === '/status') {
    const s = ctx.status()
    const quota = s.limit === null ? 'illimité (admin)' : `${s.used}/${s.limit} (${s.remaining} restants)`
    return {
      reply: [
        `Plan : ${s.plan}`,
        `Quota ${s.period} : ${quota}`,
        `Non-lus : ${s.unread} · total : ${s.total}`,
        `Version : ${ctx.version}`
      ].join('\n'),
      kind: 'command'
    }
  }
  if (cmd === '/stats') {
    const s = ctx.stats()
    const sources = (s.by_source || []).map(x => `${x.source} ${x.count}`).join(' · ') || 'aucune'
    const levels = (s.by_level || []).map(x => `${x.level} ${x.count}`).join(' · ') || 'aucune'
    return {
      reply: `Total ${s.total} · non-lus ${s.unread}\nSources : ${sources}\nNiveaux : ${levels}`,
      kind: 'command'
    }
  }
  if (cmd === '/list') {
    const n = Math.min(20, Math.max(1, Number.parseInt(args || '5', 10) || 5))
    const { items } = ctx.list({ limit: n })
    if (!items.length) return { reply: 'Aucune notification.', kind: 'command' }
    const lines = items.map((item, i) =>
      `${i + 1}. ${item.read ? '○' : '●'} [${item.source}] ${item.title} — ${fmtDate(item.created_at)}\n   ${item.id}`)
    return { reply: lines.join('\n'), kind: 'command' }
  }
  if (cmd === '/read') {
    if (!args) return { reply: 'Usage : /read <id>', kind: 'command' }
    const found = ctx.find(args)
    if (!found) return { reply: `Introuvable : ${args}`, kind: 'command' }
    ctx.update(found.id, { read: true })
    return { reply: `Lu · ${found.id} — ${found.title}`, kind: 'command' }
  }
  if (cmd === '/echo') {
    if (!args) return { reply: 'Usage : /echo <texte>', kind: 'command' }
    const { notification } = ctx.create({ title: 'Écho du chat', body: args.slice(0, 4000), level: 'info', tags: ['chat'] })
    return { reply: `Écho créé · ${notification.id}`, kind: 'command', data: { notification } }
  }
  return { reply: `Commande inconnue : ${cmd}\n${HELP}`, kind: 'command' }
}
