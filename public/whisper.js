/* WHISPER-ECHO — surface d'écho discret.
   Flux : notification → flash sonar bleu néon → bouton néon discret → clic → brouillard de verre. */
const $ = selector => document.querySelector(selector)
const SAMPLE = window.__WHISPER_SAMPLE__ || null
const params = new URLSearchParams(location.search)
const FORCE_DEMO = Boolean(SAMPLE || params.has('demo'))
const STORAGE_KEY = 'whisper-echo.key'
const LIVE_RGB = { info: '87, 215, 255', success: '109, 255, 214', warning: '255, 198, 107', critical: '255, 122, 138' }

const els = {
  sonar: $('#sonar'), beacon: $('#echo-beacon'), beaconCount: $('#beacon-count'),
  tab: $('#whisper-tab'), tabBadge: $('#tab-badge'), panel: $('#whisper-panel'),
  close: $('#panel-close'), tabNotifications: $('#tab-notifications'), tabChat: $('#tab-chat'),
  viewNotifications: $('#view-notifications'), viewChat: $('#view-chat'),
  listView: $('#list-view'), detailView: $('#detail-view'), list: $('#notif-list'), empty: $('#empty-state'),
  markAll: $('#mark-all'), liveDot: $('#live-dot'), planChip: $('#plan-chip'),
  detailBack: $('#detail-back'), detailSource: $('#detail-source'), detailTime: $('#detail-time'),
  detailTitle: $('#detail-title'), detailBody: $('#detail-body'), detailData: $('#detail-data'),
  detailLink: $('#detail-link'), detailRead: $('#detail-read'), detailDismiss: $('#detail-dismiss'),
  chatScroll: $('#chat-scroll'), chatForm: $('#chat-form'), chatInput: $('#chat-input'),
  connectBox: $('#connect-box'), apiKey: $('#api-key'), connectBtn: $('#connect-btn'),
  footNote: $('#foot-note'), toast: $('#toast')
}

const state = {
  demo: false, key: '', me: null, notifications: [], known: new Set(),
  panelOpen: false, tab: 'notifications', detailId: null, es: null, retryTimer: null,
  sonarTimer: null, beaconTimer: null, chat: [], connected: false, toastTimer: null, demoSerial: 0
}

if (params.get('overlay') === '1') document.body.classList.add('overlay')

/* ------------------------------------------------------------------ utils */
const pad2 = n => String(n).padStart(2, '0')
function fmtTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  return sameDay ? hm : `${pad2(date.getDate())} ${date.toLocaleDateString('fr-CA', { month: 'short' })} · ${hm}`
}
function unreadCount() { return state.notifications.filter(n => !n.read && !n.dismissed_at).length }
function showToast(text, ms = 2600) {
  els.toast.textContent = text
  els.toast.hidden = false
  void els.toast.offsetWidth
  els.toast.classList.add('is-visible')
  clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => {
    els.toast.classList.remove('is-visible')
    setTimeout(() => { els.toast.hidden = true }, 260)
  }, ms)
}

/* --------------------------------------------------------------- transport */
async function api(path, opts = {}) {
  const headers = { accept: 'application/json' }
  if (state.key) headers.authorization = `Bearer ${state.key}`
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  Object.assign(headers, opts.headers || {})
  const response = await fetch(path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    cache: 'no-store'
  })
  let data = null
  try { data = await response.json() } catch { /* empty body */ }
  if (!response.ok) {
    const error = new Error(data?.error?.message || `HTTP ${response.status}`)
    error.status = response.status
    error.code = data?.error?.code
    throw error
  }
  return data
}

/* -------------------------------------------------------------- indicators */
function triggerEcho(level = 'info') {
  els.sonar.dataset.level = level
  els.sonar.style.setProperty('--flash-rgb', LIVE_RGB[level] || LIVE_RGB.info)
  els.sonar.classList.remove('is-active')
  // Force a reflow so the animation restarts even on rapid successive echoes.
  void els.sonar.offsetWidth
  els.sonar.classList.add('is-active')
  clearTimeout(state.sonarTimer)
  state.sonarTimer = setTimeout(() => els.sonar.classList.remove('is-active'), 1450)
}

function syncIndicators() {
  const unread = unreadCount()
  // Un seul indicateur visible à la fois : le bouton néon discret quand le panneau est fermé,
  // la pastille du bouton flottant quand le panneau est ouvert.
  if (unread > 0 && state.panelOpen) {
    els.tabBadge.hidden = false
    els.tabBadge.textContent = unread > 9 ? '9+' : String(unread)
  } else {
    els.tabBadge.hidden = true
  }
  if (unread > 0 && !state.panelOpen) {
    els.beaconCount.textContent = unread > 9 ? '9+' : String(unread)
    els.beacon.hidden = false
    // Reflow explicite : l'apparition (transition CSS) fonctionne même quand rAF est gelé.
    void els.beacon.offsetWidth
    els.beacon.classList.add('is-visible')
  } else {
    els.beacon.classList.remove('is-visible')
    els.beacon.hidden = true
  }
}

function showBeaconAfterFlash() {
  clearTimeout(state.beaconTimer)
  state.beaconTimer = setTimeout(() => {
    if (!state.panelOpen) syncIndicators()
  }, 900)
}

/* --------------------------------------------------------------- rendering */
function renderList() {
  const items = state.notifications
    .filter(n => !n.dismissed_at)
    .slice()
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  els.list.replaceChildren()
  els.empty.hidden = items.length > 0
  for (const n of items) {
    const li = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'notif-item' + (n.read ? '' : ' is-unread')
    button.dataset.id = n.id
    button.dataset.level = n.level || 'info'
    button.setAttribute('aria-label', `${n.source} : ${n.title}${n.read ? '' : ' (non lu)'}`)

    const top = document.createElement('span')
    top.className = 'notif-top'
    const chip = document.createElement('span')
    chip.className = 'source-chip'
    chip.dataset.source = n.source
    chip.textContent = n.source
    const time = document.createElement('span')
    time.className = 'notif-time'
    time.textContent = fmtTime(n.created_at)
    top.append(chip, time)

    const title = document.createElement('span')
    title.className = 'notif-title'
    title.textContent = n.title
    const preview = document.createElement('span')
    preview.className = 'notif-preview'
    preview.textContent = n.body || '—'

    button.append(top, title, preview)
    button.addEventListener('click', () => openDetail(n.id))
    li.append(button)
    els.list.append(li)
  }
  if (state.detailId) renderDetail()
}

function renderDetail() {
  const n = state.notifications.find(x => x.id === state.detailId)
  if (!n) { backToList(); return }
  els.detailSource.textContent = n.source
  els.detailSource.dataset.source = n.source
  els.detailTime.textContent = fmtTime(n.created_at)
  els.detailTitle.textContent = n.title
  els.detailBody.textContent = n.body || '—'
  const data = n.data && typeof n.data === 'object' ? n.data : {}
  const hasData = Object.keys(data).length > 0
  els.detailData.hidden = !hasData
  if (hasData) els.detailData.textContent = JSON.stringify(data, null, 2)
  if (n.deep_link) {
    els.detailLink.hidden = false
    els.detailLink.href = n.deep_link
  } else {
    els.detailLink.hidden = true
    els.detailLink.removeAttribute('href')
  }
  els.detailRead.hidden = Boolean(n.read)
}

function renderChat() {
  els.chatScroll.replaceChildren()
  for (const message of state.chat) {
    const bubble = document.createElement('div')
    bubble.className = `bubble ${message.role}`
    bubble.textContent = message.text
    els.chatScroll.append(bubble)
  }
  els.chatScroll.scrollTop = els.chatScroll.scrollHeight
}

/* ---------------------------------------------------------------- actions */
function upsertNotification(n) {
  const index = state.notifications.findIndex(x => x.id === n.id)
  if (index >= 0) state.notifications[index] = n
  else state.notifications.unshift(n)
}

function handleIncoming(n) {
  if (!n || !n.id || state.known.has(n.id)) return
  state.known.add(n.id)
  state.notifications.unshift(n)
  renderList()
  if (state.detailId) renderDetail()
  triggerEcho(n.level || 'info')
  // Pendant le flash, aucun bouton n'apparaît : le beacon naît après l'écho (620 ms).
  if (state.panelOpen) syncIndicators()
  else showBeaconAfterFlash()
}

async function markRead(id) {
  const current = state.notifications.find(n => n.id === id)
  if (!current || current.read) return
  const at = new Date().toISOString()
  if (state.demo) {
    current.read = true; current.read_at = at
  } else {
    try {
      const updated = await api(`/v1/notifications/${encodeURIComponent(id)}`, { method: 'PATCH', body: { read: true } })
      upsertNotification(updated)
    } catch (error) { showToast(`Lecture non enregistrée : ${error.message}`); return }
  }
  renderList(); renderDetail(); syncIndicators()
}

async function markAllRead() {
  if (unreadCount() === 0) { showToast('Tout est déjà lu.'); return }
  if (state.demo) {
    const at = new Date().toISOString()
    for (const n of state.notifications) if (!n.read) { n.read = true; n.read_at = at }
  } else {
    try { await api('/v1/notifications/read-all', { method: 'POST' }) }
    catch (error) { showToast(`Impossible de tout marquer : ${error.message}`); return }
    const at = new Date().toISOString()
    for (const n of state.notifications) if (!n.read) { n.read = true; n.read_at = at }
  }
  renderList(); renderDetail(); syncIndicators()
}

async function dismissNotification(id) {
  if (state.demo) {
    state.notifications = state.notifications.filter(n => n.id !== id)
  } else {
    try { await api(`/v1/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' }) }
    catch (error) { showToast(`Rejet impossible : ${error.message}`); return }
    state.notifications = state.notifications.filter(n => n.id !== id)
  }
  backToList(); syncIndicators()
}

function openDetail(id, { mark = true } = {}) {
  state.detailId = id
  els.listView.hidden = true
  els.detailView.hidden = false
  renderDetail()
  const n = state.notifications.find(x => x.id === id)
  if (mark && n && !n.read) markRead(id)
  els.detailBack.focus({ preventScroll: true })
}

function backToList() {
  state.detailId = null
  els.detailView.hidden = true
  els.listView.hidden = false
  renderList()
}

function openPanel({ focus = true } = {}) {
  if (state.panelOpen) { syncIndicators(); return }
  state.panelOpen = true
  els.panel.hidden = false
  els.tab.setAttribute('aria-expanded', 'true')
  renderList(); renderChat()
  if (state.detailId) { els.listView.hidden = true; els.detailView.hidden = false } else { els.listView.hidden = false; els.detailView.hidden = true }
  syncIndicators()
  if (focus) els.close.focus({ preventScroll: true })
}

function closePanel({ focusTab = false } = {}) {
  if (!state.panelOpen) return
  state.panelOpen = false
  els.panel.hidden = true
  els.tab.setAttribute('aria-expanded', 'false')
  syncIndicators()
  if (focusTab) els.tab.focus({ preventScroll: true })
}

function switchTab(tab) {
  state.tab = tab
  const isNotif = tab === 'notifications'
  els.tabNotifications.classList.toggle('is-active', isNotif)
  els.tabChat.classList.toggle('is-active', !isNotif)
  els.tabNotifications.setAttribute('aria-selected', String(isNotif))
  els.tabChat.setAttribute('aria-selected', String(!isNotif))
  els.viewNotifications.hidden = !isNotif
  els.viewChat.hidden = isNotif
  if (!isNotif) { renderChat(); els.chatInput.focus({ preventScroll: true }) }
}

/* ------------------------------------------------------------------- chat */
function appendChat(role, text) {
  state.chat.push({ role, text })
  renderChat()
}

function demoChatReply(message) {
  const text = message.trim()
  const [cmd, ...rest] = text.split(/\s+/)
  const arg = rest.join(' ')
  if (cmd === '/help' || cmd === '/start') {
    return '/help — cette aide\n/status — plan, quota, non-lus\n/list — dernières notifications\n/read <id> — marquer lue\n/echo <texte> — créer un écho\n/stats — comptes'
  }
  if (cmd === '/status') {
    const unread = unreadCount()
    return `Plan : échantillon\nQuota : —\nNon-lus : ${unread} · total : ${state.notifications.length}\nVersion : 1.0.0`
  }
  if (cmd === '/list') {
    const items = state.notifications.slice(0, 5)
    if (!items.length) return 'Aucune notification.'
    return items.map((n, i) => `${i + 1}. ${n.read ? '○' : '●'} [${n.source}] ${n.title} — ${fmtTime(n.created_at)}\n   ${n.id}`).join('\n')
  }
  if (cmd === '/echo') {
    if (!arg) return 'Usage : /echo <texte>'
    const n = {
      id: `ntf_demo_chat_${++state.demoSerial}`, source: 'chat', title: 'Écho du chat', body: arg.slice(0, 4000),
      level: 'info', tags: ['chat'], data: {}, created_at: new Date().toISOString(), read: false, deep_link: null
    }
    state.notifications.unshift(n); state.known.add(n.id)
    renderList(); triggerEcho('info'); showBeaconAfterFlash(); syncIndicators()
    return `Écho créé · ${n.id}`
  }
  if (cmd === '/stats') {
    const sources = {}
    for (const n of state.notifications) sources[n.source] = (sources[n.source] || 0) + 1
    return `Total ${state.notifications.length} · non-lus ${unreadCount()}\nSources : ${Object.entries(sources).map(([k, v]) => `${k} ${v}`).join(' · ')}`
  }
  return 'Je suis le bot WHISPER-ECHO. Écris /help pour la liste des commandes.'
}

async function sendChat(text) {
  const message = text.trim()
  if (!message) return
  appendChat('user', message)
  els.chatInput.value = ''
  if (!state.demo && !state.connected) {
    appendChat('bot', 'Connecte une clé API pour parler au bot.')
    return
  }
  try {
    let response
    if (state.demo) response = { reply: demoChatReply(message) }
    else response = await api('/v1/chat', { method: 'POST', body: { message } })
    appendChat('bot', response.reply || '…')
    if (response.data?.notification) {
      const n = response.data.notification
      if (!state.known.has(n.id)) { state.known.add(n.id); state.notifications.unshift(n); renderList(); syncIndicators() }
    }
  } catch (error) {
    appendChat('bot', `Erreur : ${error.message}`)
  }
}

/* ---------------------------------------------------------------- live mode */
async function refreshList({ initial = false } = {}) {
  const data = await api('/v1/notifications?limit=50')
  state.notifications = data.items || []
  if (initial) state.known = new Set(state.notifications.map(n => n.id))
  renderList(); syncIndicators()
}

async function connectStream() {
  if (state.demo || !state.key) return
  if (state.es) { try { state.es.close() } catch { /* ignore */ } state.es = null }
  els.liveDot.dataset.state = 'connecting'
  const ticket = await api('/v1/stream/ticket', { method: 'POST' })
  const source = new EventSource(`/v1/stream?ticket=${encodeURIComponent(ticket.ticket)}`)
  state.es = source
  source.addEventListener('ready', () => { els.liveDot.dataset.state = 'on' })
  source.addEventListener('notification', event => {
    try { handleIncoming(JSON.parse(event.data)) } catch { /* malformed */ }
  })
  source.addEventListener('notification.updated', event => {
    try { upsertNotification(JSON.parse(event.data)); renderList(); renderDetail(); syncIndicators() } catch { /* ignore */ }
  })
  source.addEventListener('notifications.read_all', () => {
    const at = new Date().toISOString()
    for (const n of state.notifications) if (!n.read) { n.read = true; n.read_at = at }
    renderList(); renderDetail(); syncIndicators()
  })
  source.onerror = () => {
    els.liveDot.dataset.state = 'connecting'
    try { source.close() } catch { /* ignore */ }
    if (state.es === source) state.es = null
    clearTimeout(state.retryTimer)
    state.retryTimer = setTimeout(() => { if (state.key && state.connected) connectStream().catch(() => {}) }, 3000)
  }
}

async function connectWithKey(key) {
  const cleaned = String(key || '').trim()
  if (!cleaned) { showToast('Entre une clé API.'); return }
  state.key = cleaned
  try { localStorage.setItem(STORAGE_KEY, cleaned) } catch { /* private mode */ }
  els.liveDot.dataset.state = 'connecting'
  els.planChip.textContent = 'connexion…'
  try {
    const me = await api('/v1/me')
    state.me = me
    state.connected = true
    els.planChip.textContent = me.plan?.label || me.key?.plan || 'plan'
    els.connectBox.hidden = true
    els.footNote.textContent = `Écho flash + brouillard discret · ${me.key?.name || 'clé'}`
    await refreshList({ initial: true })
    await connectStream()
  } catch (error) {
    state.connected = false
    els.liveDot.dataset.state = 'off'
    els.planChip.textContent = 'hors ligne'
    els.connectBox.hidden = false
    showToast(error.status === 401 ? 'Clé refusée — vérifie la clé API.' : `Connexion impossible : ${error.message}`)
  }
}

/* --------------------------------------------------------------- demo mode */
function demoSeed() {
  const now = Date.now()
  return [
    {
      id: 'ntf_demo_hermes', source: 'hermes', title: 'Audit des crons terminé',
      body: 'Les vérifications sont passées : 45 règles intactes, 4 routines corrigées. Rapport prêt dans AUDIT_CRONS_20261214.',
      level: 'success', priority: 6, tags: ['hermes', 'rapport'], data: { session: 'default', chantier: 'crons' },
      created_at: new Date(now - 140000).toISOString(), read: true, read_at: new Date(now - 120000).toISOString(), deep_link: null
    },
    {
      id: 'ntf_demo_cline', source: 'cline', title: 'Approbation requise',
      body: 'Cline demande l’autorisation d’écrire 3 fichiers dans le dépôt FRONTEND-DESIGN_Awen.',
      level: 'warning', priority: 7, tags: ['cline', 'approbation'], data: { repo: 'FRONTEND-DESIGN_Awen', branche: 'dev/echo-r28' },
      created_at: new Date(now - 420000).toISOString(), read: true, read_at: null,
      deep_link: 'https://github.com/kallok-code/WHISPER-ECHO'
    },
    {
      id: 'ntf_demo_gps', source: 'gps', title: 'GPS · Arrivée au bureau',
      body: '46.90630, -70.90600 · ±12 m',
      level: 'info', priority: 5, tags: ['gps', 'arrival'], data: { lat: 46.9063, lon: -70.906, accuracy_m: 12, event: 'arrival' },
      created_at: new Date(now - 780000).toISOString(), read: true, read_at: null, deep_link: null
    },
    {
      id: 'ntf_demo_telegram', source: 'telegram', title: 'Telegram · Kevin',
      body: 'Rappel : valider le design du sonar ce soir.',
      level: 'info', priority: 5, tags: ['telegram', 'message'], data: { chat_id: 42, kind: 'message' },
      created_at: new Date(now - 1200000).toISOString(), read: true, read_at: null, deep_link: null
    }
  ]
}

function sampleIncoming() {
  const templates = [
    { source: 'hermes', title: 'Réponse prête', body: 'Le plan complet est disponible dans la console — 3 décisions t’attendent.', level: 'info', data: { session: 'default' } },
    { source: 'cline', title: 'Commit poussé sur main', body: '8 tests verts, 0 avertissement. Le filtre de notification est actif.', level: 'success', data: { branche: 'main', fichiers: 14 } },
    { source: 'gps', title: 'GPS · Départ détecté', body: '46.90630, -70.90600 · ±8 m', level: 'info', data: { lat: 46.9063, lon: -70.906, accuracy_m: 8, event: 'departure' } }
  ]
  const t = templates[state.demoSerial % templates.length]
  const n = {
    id: `ntf_demo_${++state.demoSerial}`, source: t.source, title: t.title, body: t.body, level: t.level,
    priority: 5, tags: [t.source], data: t.data, created_at: new Date().toISOString(), read: false, read_at: null, deep_link: null
  }
  handleIncoming(n)
  return n
}

function freezeEcho() {
  clearTimeout(state.sonarTimer)
  clearTimeout(state.beaconTimer)
  const rings = [...els.sonar.querySelectorAll('.ring')]
  rings.forEach((ring, index) => {
    ring.style.animationDelay = `-${Math.max(0, 0.46 - index * 0.13)}s`
    ring.style.animationPlayState = 'paused'
  })
  const wash = els.sonar.querySelector('.screen-wash')
  if (wash) { wash.style.animationDelay = '-0.30s'; wash.style.animationPlayState = 'paused' }
  els.sonar.classList.add('is-active')
  els.beacon.classList.remove('is-visible')
  els.beacon.hidden = true
}

function buildSampleBar() {
  const bar = document.createElement('div')
  bar.className = 'sample-bar'
  const label = document.createElement('strong')
  label.textContent = 'Échantillon design'
  bar.append(label)
  const actions = [
    ['Écho flash', () => sampleIncoming()],
    ['Ouvrir', () => { openPanel(); switchTab('notifications') }],
    ['Chat', () => { openPanel(); switchTab('chat') }],
    ['Réinitialiser', () => location.reload()]
  ]
  for (const [text, handler] of actions) {
    const b = document.createElement('button')
    b.type = 'button'; b.textContent = text; b.addEventListener('click', handler)
    bar.append(b)
  }
  document.body.append(bar)
  const hint = document.createElement('p')
  hint.className = 'sample-hint'
  const lead = document.createElement('b')
  lead.textContent = 'Échantillon design WHISPER-ECHO.'
  hint.append(lead, document.createTextNode(
    ' « Écho flash » joue le sonar bleu néon, puis le bouton néon discret apparaît en bas à droite. Rien ne s’ouvre avant ton clic.'
  ))
  document.body.append(hint)
}

function setupDemo() {
  state.demo = true
  state.notifications = demoSeed()
  state.known = new Set(state.notifications.map(n => n.id))
  state.chat = [
    { role: 'bot', text: 'WHISPER-ECHO · bot\nÉcris /help pour les commandes.' }
  ]
  els.connectBox.hidden = true
  els.planChip.textContent = 'démo'
  els.liveDot.dataset.state = 'on'
  els.footNote.textContent = 'Le panneau s’ouvre uniquement au clic'
  buildSampleBar()
  renderList(); renderChat(); syncIndicators()

  const sampleState = (SAMPLE && SAMPLE.state) || params.get('state') || 'idle'
  if (sampleState === 'open') {
    const cline = state.notifications.find(n => n.id === 'ntf_demo_cline')
    if (cline) { cline.read = false; cline.read_at = null }
    openPanel({ focus: false })
    renderList()
    if (cline) openDetail(cline.id, { mark: false })
  } else if (sampleState === 'flash') {
    setTimeout(() => {
      state.notifications.slice(0, 1).forEach(n => { state.known.delete(n.id) })
      sampleIncoming()
      freezeEcho()
    }, 60)
  } else if (sampleState === 'beacon') {
    setTimeout(() => {
      sampleIncoming()
      setTimeout(() => { clearTimeout(state.beaconTimer); syncIndicators() }, 80)
    }, 60)
  } else if (sampleState === 'chat') {
    openPanel({ focus: false })
    switchTab('chat')
    appendChat('user', '/status')
    appendChat('bot', demoChatReply('/status'))
  }
}

/* ------------------------------------------------------------------ events */
els.tab.addEventListener('click', () => {
  if (state.panelOpen) closePanel({ focusTab: true })
  else openPanel()
})
els.beacon.addEventListener('click', event => { event.stopPropagation(); openPanel() })
els.close.addEventListener('click', () => closePanel({ focusTab: true }))
els.tabNotifications.addEventListener('click', () => switchTab('notifications'))
els.tabChat.addEventListener('click', () => switchTab('chat'))
els.markAll.addEventListener('click', markAllRead)
els.detailBack.addEventListener('click', backToList)
els.detailRead.addEventListener('click', () => { if (state.detailId) markRead(state.detailId) })
els.detailDismiss.addEventListener('click', () => { if (state.detailId) dismissNotification(state.detailId) })

els.chatForm.addEventListener('submit', event => {
  event.preventDefault()
  const text = els.chatInput.value
  els.chatInput.value = ''
  sendChat(text)
})

els.connectBtn.addEventListener('click', () => connectWithKey(els.apiKey.value))
els.apiKey.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); connectWithKey(els.apiKey.value) } })

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && state.panelOpen) { event.preventDefault(); closePanel({ focusTab: true }) }
})
document.addEventListener('pointerdown', event => {
  if (!state.panelOpen) return
  const target = event.target
  if (els.panel.contains(target) || els.tab.contains(target) || els.beacon.contains(target)) return
  if (target.closest && target.closest('.sample-bar')) return
  closePanel()
})

/* -------------------------------------------------------------------- boot */
if (FORCE_DEMO) {
  setupDemo()
} else {
  try { state.key = localStorage.getItem(STORAGE_KEY) || '' } catch { state.key = '' }
  els.connectBox.hidden = Boolean(state.key)
  if (state.key) connectWithKey(state.key)
  else { els.liveDot.dataset.state = 'off'; els.planChip.textContent = 'hors ligne' }
}

async function chargerXp() {
  try {
    const r = await fetch('/xp.json', { cache: 'no-store' })
    if (!r.ok) return
    const xp = await r.json()
    const pct = Math.max(0, Math.min(100, Number(xp.pct) || 0))
    els.tab.style.setProperty('--xp', String(pct))
    if (xp.xp_texte) els.tab.title = `${xp.xp_texte} — ${pct} %`
  } catch { /* échantillon autonome / hors ligne : silencieux */ }
}
chargerXp()

window.__whisper = {
  state, handleIncoming, triggerEcho, openPanel, closePanel, switchTab, openDetail,
  sampleIncoming, freezeEcho, syncIndicators, renderList
}
