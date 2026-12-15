/* WHISPER-ECHO — surface d'écho discret.
   Flux : notification → flash sonar bleu néon → bouton néon discret → clic → brouillard de verre. */
const $ = selector => document.querySelector(selector)
const SAMPLE = window.__WHISPER_SAMPLE__ || null
const params = new URLSearchParams(location.search)
const FORCE_DEMO = Boolean(SAMPLE || params.has('demo'))
const PILOT = !FORCE_DEMO && params.get('pilot') === '1' && location.hostname === '127.0.0.1'
let pairing = false
// Clé limitée à l'onglet. Jamais exportée dans window.__whisper ni relue du stockage.
let credential = ''
let profile = null
let lifetime
let currentStream
const SESSION_NOTE = PILOT ? 'Code à usage unique de la fenêtre du pilote.' : 'Clé temporaire pour cet onglet seulement.'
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
  footNote: $('#foot-note'), toast: $('#toast'),
  disconnectBtn: $('#disconnect-btn'), demoXp: $('#demo-xp')
}

const state = {
  demo: false, stale: false, notifications: [], known: new Set(),
  panelOpen: false, tab: 'notifications', detailId: null, retryTimer: null,
  sonarTimer: null, beaconTimer: null, chat: [], connected: false, toastTimer: null,
  demoSerial: 0, demoTimer: null, opener: null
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
    state.toastTimer = setTimeout(() => { els.toast.hidden = true }, 260)
  }, ms)
}

/* --------------------------------------------------------------- transport */
async function api(path, opts = {}) {
  const headers = { accept: 'application/json' }
  if (!credential || !lifetime || state.demo) throw new Error('Session fermée')
  headers.authorization = `Bearer ${credential}`
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  Object.assign(headers, opts.headers || {})
  const response = await fetch(path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]),
    redirect: 'error',
    cache: 'no-store'
  })
  let data = null
  try { data = await response.json() } catch { /* empty body */ }
  if (!response.ok) {
    const error = new Error(data?.error?.message || `HTTP ${response.status}`)
    error.status = response.status
    if (response.status === 429) error.retryAfter = Number(response.headers.get('retry-after')) * 1000
    error.code = data?.error?.code
    throw error
  }
  return data
}

/* -------------------------------------------------------------- indicators */
function triggerEcho(level = 'info') {
  if (state.demo) releaseDemoFlash()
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
  els.beacon.setAttribute('aria-label', `Afficher les notifications · ${unread} non ${unread === 1 ? 'lue' : 'lues'}`)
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
  const focusedId = document.activeElement?.dataset?.id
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
    if (focusedId === n.id && state.panelOpen && state.tab === 'notifications' && !state.detailId) {
      button.focus({ preventScroll: true })
    }
  }
  if (state.detailId) renderDetail()
}

function canWrite() {
  return state.demo || (state.connected && Boolean(profile?.key?.scopes?.includes('notify:write')))
}

function renderDetail() {
  if (!state.detailId) return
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
  els.detailData.textContent = hasData ? JSON.stringify(data, null, 2) : ''
  if (n.deep_link && !state.stale) {
    els.detailLink.hidden = false
    els.detailLink.href = n.deep_link
  } else {
    els.detailLink.hidden = true
    els.detailLink.removeAttribute('href')
  }
  if (n.read && document.activeElement === els.detailRead) els.detailBack.focus()
  els.detailRead.hidden = Boolean(n.read) || !canWrite()
  els.detailDismiss.hidden = !canWrite()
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
function handleIncoming(n) {
  if (!n || !n.id || state.known.has(n.id)) return
  state.known.add(n.id)
  state.notifications.unshift(n)
  renderList()
  if (state.detailId) renderDetail()
  triggerEcho(n.level || 'info')
  // L’indicateur attend 900 ms quand le panneau est fermé.
  if (state.panelOpen) syncIndicators()
  else showBeaconAfterFlash()
}

function markDemoRead(n) {
  if (n.read) return
  n.read = true
  n.read_at = new Date().toISOString()
  renderList()
  syncIndicators()
}

async function markRead(id) {
  if (!canWrite()) return
  const current = state.notifications.find(n => n.id === id)
  if (!current || current.read) return
  if (state.demo) return markDemoRead(current)
  const epoch = generation
  try {
    const updated = await api(`/v1/notifications/${encodeURIComponent(id)}`, { method: 'PATCH', body: { read: true } })
    // L'identifiant peut avoir été rétabli entre-temps. Seule la même version est modifiable.
    const index = state.notifications.indexOf(current)
    if (epoch !== generation || index < 0) return
    state.notifications[index] = updated
  } catch (error) { actionError(error, epoch, 'Lecture non confirmée.'); return }
  renderList(); syncIndicators()
}

async function markAllRead() {
  if (!canWrite()) return
  const pending = new Set(state.notifications.filter(n => !n.read && !n.dismissed_at))
  if (!pending.size) { showToast('Tout est déjà lu.'); return }
  if (!state.demo) {
    const epoch = generation
    try { await api('/v1/notifications/read-all', { method: 'POST' }) }
    catch (error) { actionError(error, epoch, 'Lecture globale non confirmée.'); return }
    if (epoch !== generation) return
  }
  // Écarter à la fois les arrivées et les objets remplacés par le flux pendant le POST.
  const at = new Date().toISOString()
  state.notifications = state.notifications.map(n =>
    pending.has(n) && !n.read ? { ...n, read: true, read_at: at } : n)
  renderList(); syncIndicators()
}

async function dismissNotification(id) {
  if (!canWrite()) return
  const current = state.notifications.find(n => n.id === id)
  if (!current) return
  if (!state.demo) {
    const epoch = generation
    try { await api(`/v1/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' }) }
    catch (error) { actionError(error, epoch, 'Rejet non confirmé.'); return }
    if (epoch !== generation || !state.notifications.includes(current)) return
  }
  state.notifications = state.notifications.filter(n => n !== current)
  if (state.detailId === id) backToList()
  else renderList()
  syncIndicators()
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
  const previous = state.detailId
  state.detailId = null
  els.detailView.hidden = true
  els.listView.hidden = false
  renderList()
  if (previous && state.panelOpen && state.tab === 'notifications') focusNotification(previous)
}

function focusNotification(id) {
  const buttons = Array.from(els.list.children, li => li.children[0])
  const target = buttons.find(button => button.dataset.id === id) || buttons[0] || els.tabNotifications
  target.focus()
}

function openNotifications(opener) {
  state.detailId = null
  switchTab('notifications')
  if (state.panelOpen) backToList()
  else openPanel({ focus: false, opener })
  const unread = state.notifications.find(n => !n.dismissed_at && !n.read)
  focusNotification(unread?.id)
}

function openPanel({ focus = true, opener = els.tab } = {}) {
  if (state.panelOpen) { syncIndicators(); return }
  state.opener = opener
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
  els.apiKey.value = ''
  els.panel.hidden = true
  els.tab.setAttribute('aria-expanded', 'false')
  syncIndicators()
  if (focusTab) {
    const target = state.opener && !state.opener.hidden ? state.opener : els.tab
    target.focus({ preventScroll: true })
  }
  state.opener = null
}

function switchTab(tab, { focusInput = true } = {}) {
  state.tab = tab
  const isNotif = tab === 'notifications'
  els.tabNotifications.classList.toggle('is-active', isNotif)
  els.tabChat.classList.toggle('is-active', !isNotif)
  els.tabNotifications.setAttribute('aria-selected', String(isNotif))
  els.tabChat.setAttribute('aria-selected', String(!isNotif))
  els.tabNotifications.tabIndex = isNotif ? 0 : -1
  els.tabChat.tabIndex = isNotif ? -1 : 0
  els.markAll.hidden = !isNotif || !canWrite()
  els.viewNotifications.hidden = !isNotif
  els.viewChat.hidden = isNotif
  if (!isNotif) {
    renderChat()
    if (focusInput) els.chatInput.focus({ preventScroll: true })
  }
}

function navigateTabs(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || els.tabChat.hidden) return
  let next
  if (event.key === 'Home') next = els.tabNotifications
  else if (event.key === 'End') next = els.tabChat
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    next = event.currentTarget === els.tabNotifications ? els.tabChat : els.tabNotifications
  } else return
  event.preventDefault()
  switchTab(next === els.tabNotifications ? 'notifications' : 'chat', { focusInput: false })
  next.focus()
}

/* ------------------------------------------------------------------- chat */
function appendChat(role, text) {
  state.chat.push({ role, text })
  renderChat()
}

function demoChatReply(message) {
  const text = message.trim()
  const [command, ...rest] = text.split(/\s+/)
  const cmd = command.toLowerCase()
  const arg = rest.join(' ')
  if (cmd === '/help' || cmd === '/start') {
    return '/help — cette aide\n/status — mode et non-lus\n/list — dernières notifications\n/read <id> — marquer lue\n/echo <texte> — créer un écho\n/stats — comptes'
  }
  if (cmd === '/status') {
    const unread = unreadCount()
    return `Démonstration locale · données fictives\nNon-lus : ${unread} · total : ${state.notifications.length}`
  }
  if (cmd === '/list') {
    const items = state.notifications.slice(0, 5)
    if (!items.length) return 'Aucune notification.'
    return items.map((n, i) => `${i + 1}. ${n.read ? '○' : '●'} [${n.source}] ${n.title} — ${fmtTime(n.created_at)}\n   ${n.id}`).join('\n')
  }
  if (cmd === '/read') {
    if (!arg) return 'Usage : /read <id>'
    const matches = state.notifications.filter(n => !n.dismissed_at && n.id.startsWith(arg))
    const exact = matches.find(n => n.id === arg)
    if (!matches.length) return `Introuvable : ${arg}`
    if (!exact && matches.length > 1) return 'Identifiant ambigu. Utilise l’identifiant complet de /list.'
    const n = exact || matches[0]
    markDemoRead(n)
    return `Lu · ${n.id} — ${n.title}`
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
  if (!message || (!state.demo && (!state.connected || els.tabChat.hidden))) return
  const epoch = generation
  appendChat('user', message)
  els.chatInput.value = ''
  try {
    let response
    if (state.demo) response = { reply: demoChatReply(message) }
    else response = await api('/v1/chat', { method: 'POST', body: { message } })
    if (epoch !== generation) return
    appendChat('bot', response.reply || '…')
    if (response.data?.notification) {
      const n = response.data.notification
      if (!state.known.has(n.id)) { state.known.add(n.id); state.notifications.unshift(n); renderList(); syncIndicators() }
    }
  } catch (error) {
    actionError(error, epoch, 'Réponse non reçue. Vérifie le résultat avant de réessayer.')
  }
}

/* ---------------------------------------------------------------- live mode */
// Ouvrir le flux AVANT le premier GET. Les événements reçus pendant la
// pagination sont rejoués en ordre sur la copie locale, puis validés d'un coup.
let generation = 0
let failures = 0
let readyTimer

function closeStream() {
  clearTimeout(state.retryTimer)
  clearTimeout(readyTimer)
  const old = currentStream
  currentStream = null
  if (old) old.close()
}

// Couper le flux, invalider les réponses tardives et vider aussi les vues masquées.
function disconnect({ focus = true } = {}) {
  if (state.demo) return
  generation++
  credential = ''
  lifetime?.abort()
  lifetime = undefined
  closeStream()
  failures = 0
  for (const id of [state.sonarTimer, state.beaconTimer, state.toastTimer]) clearTimeout(id)
  state.connected = false
  state.stale = false
  profile = null
  state.notifications = []
  state.known.clear()
  state.chat = []
  state.detailId = null
  els.apiKey.value = ''
  els.chatInput.value = ''
  els.tabChat.hidden = true
  els.connectBox.hidden = false
  els.disconnectBtn.hidden = true
  els.liveDot.dataset.state = 'off'
  els.planChip.textContent = 'hors ligne'
  els.footNote.textContent = SESSION_NOTE
  els.sonar.classList.remove('is-active')
  els.toast.classList.remove('is-visible')
  els.toast.hidden = true
  for (const el of [els.toast, els.detailTitle, els.detailSource, els.detailTime, els.detailBody, els.detailData]) {
    el.textContent = ''
  }
  delete els.detailSource.dataset.source
  els.detailLink.removeAttribute('href')
  els.detailLink.hidden = true
  els.detailData.hidden = true
  els.detailRead.hidden = true
  els.detailDismiss.hidden = true
  els.beaconCount.textContent = els.tabBadge.textContent = '0'
  switchTab('notifications')
  backToList()
  renderChat()
  syncIndicators()
  if (focus && state.panelOpen) els.apiKey.focus()
  else if (focus && document.activeElement === els.beacon) els.tab.focus()
}

function actionError(error, epoch, message) {
  if (epoch !== generation) return
  if (error?.status === 401) unavailable(error, epoch)
  else showToast(message)
}

function unavailable(error, epoch) {
  if (epoch !== generation) return
  if ([400,401,403,404].includes(error?.status)) {
    disconnect()
    showToast('Connexion refusée. Vérifie la clé et ses droits de lecture et de flux.')
    return
  }
  generation++
  closeStream()
  state.stale = state.stale || state.connected
  state.connected = false
  els.liveDot.dataset.state = 'connecting'
  const wasChat = state.tab === 'chat'
  els.tabChat.hidden = true
  switchTab('notifications')
  if (wasChat && state.panelOpen) els.tabNotifications.focus()
  renderDetail()
  const wait = Math.max(error?.retryAfter || 0, Math.min(30000, 3000 * 2 ** Math.min(failures++, 4)))
  els.planChip.textContent = 'reconnexion…'
  els.footNote.textContent = (state.stale ? 'Données anciennes. ' : 'Flux indisponible. ') +
    'Nouvel essai dans ' + Math.ceil(wait / 1000) + ' s.'
  const pending = generation
  state.retryTimer = setTimeout(() => {
    if (pending === generation && credential) connectStream()
  }, wait)
}

function applyEvent(map, type, n) {
  if (type === 'notifications.read_all') {
    const at = new Date().toISOString()
    for (const item of map.values()) if (!item.read) {
      map.set(item.id, { ...item, read: true, read_at: at })
    }
  } else if (n?.id) {
    if (n.dismissed_at) map.delete(n.id)
    else map.set(n.id, n)
  }
}

async function connectStream() {
  if (state.demo || !credential) return
  const epoch = ++generation
  closeStream()
  els.liveDot.dataset.state = 'connecting'
  const buffered = []
  let live = false
  try {
    if (!profile) {
      const me = await api('/v1/me')
      if (epoch !== generation) return
      if (!me?.key || me.key.is_admin) throw Object.assign(new Error('Clé applicative requise'), { status: 403 })
      profile = me
    }
    const ticket = await api('/v1/stream/ticket', { method: 'POST' })
    if (epoch !== generation) return
    const source = new EventSource('/v1/stream?ticket=' + encodeURIComponent(ticket.ticket))
    currentStream = source
    readyTimer = setTimeout(() => unavailable(null, epoch), 15000)
    source.onerror = () => unavailable(null, epoch)
    for (const type of ['notification','notification.updated','notifications.read_all']) {
      source.addEventListener(type, event => {
        if (epoch !== generation) return
        try {
          const n = JSON.parse(event.data)
          if (!live) { buffered.push([type,n]); return }
          if (type === 'notification') { handleIncoming(n); return }
          const mapped = new Map(state.notifications.map(item => [item.id,item]))
          applyEvent(mapped,type,n)
          state.notifications = [...mapped.values()]
          renderList(); syncIndicators()
        } catch (err) { unavailable(err,epoch) }
      })
    }
    source.addEventListener('ready', async () => {
      if (epoch !== generation || live) return
      clearTimeout(readyTimer)
      try {
        const fresh = new Map()
        const cursors = new Set()
        let cursor = null
        do {
          const url = '/v1/notifications?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
          const data = await api(url)
          if (epoch !== generation) return
          if (!Array.isArray(data.items)) throw new Error('Liste indisponible')
          for (const n of data.items) fresh.set(n.id,n)
          cursor = data.next_cursor
          if (cursor && cursors.has(cursor)) throw new Error('Curseur répété')
          if (cursor) cursors.add(cursor)
        } while (cursor)
        for (const [type,n] of buffered) applyEvent(fresh,type,n)
        const arrived = new Set(buffered.filter(([kind]) => kind === 'notification').map(([,n]) => n.id))
        buffered.length = 0
        const sorted = [...fresh.values()].sort((a,b) => String(b.created_at).localeCompare(String(a.created_at)))
        const unseen = sorted.find(n => !n.read && !state.known.has(n.id) && (state.stale || arrived.has(n.id)))
        state.notifications = sorted
        state.known = new Set(fresh.keys())
        state.connected = true
        state.stale = false
        live = true
        failures = 0
        els.liveDot.dataset.state = 'on'
        els.planChip.textContent = profile.plan?.label || profile.key?.plan || 'en ligne'
        els.connectBox.hidden = true
        els.apiKey.value = ''
        els.tabChat.hidden = !profile.key?.scopes?.includes('chat')
        if (els.tabChat.hidden && state.tab === 'chat') switchTab('notifications')
        els.markAll.hidden = state.tab !== 'notifications' || !canWrite()
        els.footNote.textContent = (canWrite() ? 'Écho flash · ' : 'Lecture seule · ') + (profile.key?.name || 'clé applicative')
        renderList()
        if (unseen && !state.panelOpen) {
          triggerEcho(unseen.level || 'info')
          showBeaconAfterFlash()
        } else syncIndicators()
      } catch (error) { unavailable(error,epoch) }
    })
  } catch (error) { unavailable(error,epoch) }
}

async function connectWithKey(key) {
  els.apiKey.value = ''
  if (state.demo || credential) return
  let cleaned = String(key || '').trim()
  if (PILOT) {
    if (pairing) return
    if (!/^\d{8}$/.test(cleaned)) {
      showToast('Entre les 8 chiffres affichés par le pilote.')
      els.apiKey.focus()
      return
    }
    const epoch = generation
    pairing = true
    els.connectBtn.disabled = true
    try {
      const result = await fetch('/v1/pilot/pair', {
        method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({code:cleaned}), redirect:'error', cache:'no-store',
        credentials:'omit', signal:AbortSignal.timeout(5000)
      })
      if (epoch !== generation) return
      if (!result.ok) {
        showToast(result.status === 401 ? 'Code incorrect.' : 'Tape N dans la fenêtre du pilote pour un nouveau code.')
        els.apiKey.focus()
        return
      }
      cleaned = (await result.json()).token
      if (epoch !== generation) return
    } catch {
      showToast('Pilote indisponible. Vérifie sa fenêtre.')
      return
    } finally { pairing = false; els.connectBtn.disabled = false }
  }
  if (!/^wsk_[0-9a-f]{10}\.[A-Za-z0-9_-]{24,}$/.test(cleaned)) {
    showToast('Entre une clé applicative valide.')
    els.apiKey.focus()
    return
  }
  credential = cleaned
  lifetime = new AbortController()
  els.connectBox.hidden = true
  els.disconnectBtn.hidden = false
  els.planChip.textContent = 'connexion…'
  els.footNote.textContent = 'Ouverture du flux…'
  if (state.panelOpen) els.disconnectBtn.focus()
  await connectStream()
}

/* --------------------------------------------------------------- demo mode */
function demoSeed() {
  const now = Date.now()
  return [
    {
      id: 'ntf_demo_hermes', source: 'hermes', title: 'Rapport de démonstration prêt',
      body: 'Le résumé des tâches de l’atelier est disponible pour révision.',
      level: 'success', priority: 6, tags: ['hermes', 'rapport'], data: { projet: 'atelier-démo' },
      created_at: new Date(now - 140000).toISOString(), read: true, read_at: new Date(now - 120000).toISOString(), deep_link: null
    },
    {
      id: 'ntf_demo_cline', source: 'cline', title: 'Approbation requise',
      body: 'Cline attend ton accord pour modifier la maquette de démonstration. La décision se prend dans Cline.',
      level: 'warning', priority: 7, tags: ['cline', 'approbation'], data: { projet: 'atelier-démo', fichiers: 3 },
      created_at: new Date(now - 420000).toISOString(), read: true, read_at: null, deep_link: null
    },
    {
      id: 'ntf_demo_gps', source: 'gps', title: 'GPS · Arrivée simulée',
      body: 'Le véhicule de démonstration entre dans la zone A.',
      level: 'info', priority: 5, tags: ['gps', 'arrival'], data: { zone: 'A', event: 'arrival' },
      created_at: new Date(now - 780000).toISOString(), read: true, read_at: null, deep_link: null
    },
    {
      id: 'ntf_demo_telegram', source: 'telegram', title: 'Telegram · Rappel de l’équipe',
      body: 'Pense à vérifier la maquette avant la présentation.',
      level: 'info', priority: 5, tags: ['telegram', 'message'], data: { kind: 'message' },
      created_at: new Date(now - 1200000).toISOString(), read: true, read_at: null, deep_link: null
    }
  ]
}

function sampleIncoming() {
  const templates = [
    { source: 'hermes', title: 'Réponse prête', body: 'Le plan de l’atelier de démonstration attend ta relecture.', level: 'info', data: { projet: 'atelier-démo' } },
    { source: 'cline', title: 'Maquette prête', body: 'La version de démonstration est prête à comparer.', level: 'success', data: { projet: 'atelier-démo' } },
    { source: 'gps', title: 'GPS · Départ simulé', body: 'Le véhicule de démonstration quitte la zone A.', level: 'info', data: { zone: 'A', event: 'departure' } }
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

function releaseDemoFlash() {
  for (const part of els.sonar.querySelectorAll('.ring, .screen-wash')) {
    part.style.animationDelay = ''
    part.style.animationPlayState = ''
  }
}

function buildSampleBar() {
  const bar = document.createElement('div')
  bar.className = 'sample-bar'
  const label = document.createElement('strong')
  label.textContent = 'Démo locale'
  bar.append(label)
  const actions = [
    ['Écho flash', () => sampleIncoming()],
    ['Ouvrir', event => openNotifications(event.currentTarget)],
    ['Chat', event => { openPanel({ opener: event.currentTarget }); switchTab('chat') }],
    ['Réinitialiser', resetDemo]
  ]
  for (const [text, handler] of actions) {
    const b = document.createElement('button')
    b.type = 'button'; b.textContent = text; b.addEventListener('click', handler)
    bar.append(b)
  }
  const preview = document.createElement('button')
  preview.type = 'button'
  preview.className = 'preview-material'
  preview.textContent = 'Aperçu verre'
  preview.setAttribute('aria-pressed', 'false')
  preview.addEventListener('click', event => {
    const show = document.body.dataset.glassPreview !== 'on'
    if (show) document.body.dataset.glassPreview = 'on'
    else delete document.body.dataset.glassPreview
    preview.textContent = show ? 'Style système' : 'Aperçu verre'
    preview.setAttribute('aria-pressed', String(show))
    if (show) openNotifications(event.currentTarget)
  })
  bar.append(preview)
  document.body.append(bar)
  const hint = document.createElement('p')
  hint.className = 'sample-hint'
  const lead = document.createElement('b')
  lead.textContent = 'Données fictives.'
  hint.append(lead, document.createTextNode(
    ' Clique sur « Écho flash », puis sur le bouton lumineux pour lire l’alerte.'
  ))
  document.body.append(hint)
}

function resetDemo() {
  delete document.body.dataset.glassPreview
  const preview = document.querySelector('.preview-material')
  if (preview) {
    preview.textContent = 'Aperçu verre'
    preview.setAttribute('aria-pressed', 'false')
  }
  for (const timer of [state.demoTimer, state.sonarTimer, state.beaconTimer, state.toastTimer]) clearTimeout(timer)
  closePanel()
  els.sonar.classList.remove('is-active')
  releaseDemoFlash()
  els.toast.classList.remove('is-visible')
  els.toast.hidden = true
  for (const part of [els.toast, els.detailTitle, els.detailSource, els.detailTime, els.detailBody, els.detailData]) {
    part.textContent = ''
  }
  els.detailLink.removeAttribute('href')
  state.demoSerial = 0
  state.notifications = demoSeed()
  state.known = new Set(state.notifications.map(n => n.id))
  state.chat = [
    { role: 'bot', text: 'WHISPER-ECHO · bot\nÉcris /help pour les commandes.' }
  ]
  els.chatInput.value = ''
  switchTab('notifications')
  backToList()
  renderChat()
  syncIndicators()
}

function setupDemo() {
  state.demo = true
  els.connectBox.hidden = true
  els.disconnectBtn.hidden = true
  els.tabChat.hidden = false
  // Exemple fixe de la documentation JOYAUX. Aucune mesure de tâche ni lecture réseau.
  els.demoXp.textContent = 'Exemple fictif · Cristal · 350 XP · 50 % du palier'
  els.demoXp.hidden = false
  els.tab.dataset.example = 'joyaux'
  els.tab.style.setProperty('--xp', '50')
  els.tab.title = els.demoXp.textContent
  els.planChip.textContent = 'démo'
  els.liveDot.dataset.state = 'off'
  els.footNote.textContent = 'Démo locale · alertes fictives'
  buildSampleBar()
  resetDemo()

  const sampleState = (SAMPLE && SAMPLE.state) || params.get('state') || 'idle'
  if (sampleState === 'open') {
    const cline = state.notifications.find(n => n.id === 'ntf_demo_cline')
    if (cline) { cline.read = false; cline.read_at = null }
    openPanel({ focus: false })
    renderList()
    if (cline) openDetail(cline.id, { mark: false })
  } else if (sampleState === 'flash') {
    state.demoTimer = setTimeout(() => {
      sampleIncoming()
      freezeEcho()
    }, 60)
  } else if (sampleState === 'beacon') {
    state.demoTimer = setTimeout(() => {
      sampleIncoming()
      clearTimeout(state.beaconTimer)
      state.beaconTimer = setTimeout(syncIndicators, 80)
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
els.beacon.addEventListener('click', event => { event.stopPropagation(); openNotifications(els.beacon) })
els.close.addEventListener('click', () => closePanel({ focusTab: true }))
els.tabNotifications.addEventListener('click', () => switchTab('notifications'))
els.tabChat.addEventListener('click', () => switchTab('chat', { focusInput: false }))
els.tabChat.addEventListener('keydown', navigateTabs)
els.tabNotifications.addEventListener('keydown', navigateTabs)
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

els.disconnectBtn.addEventListener('click', () => disconnect())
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
  // Écarter l’ancienne clé sans la lire. Aucun stockage nécessaire pour cette version.
  try { localStorage.removeItem('whisper-echo.key') } catch { /* stockage bloqué */ }
  els.apiKey.value = ''
  els.connectBox.hidden = false
  els.disconnectBtn.hidden = true
  els.markAll.hidden = true
  els.tabChat.hidden = true
  els.demoXp.hidden = true
  els.liveDot.dataset.state = 'off'
  els.planChip.textContent = 'hors ligne'
  if (PILOT) {
    els.apiKey.placeholder = 'Code à 8 chiffres'
    els.apiKey.setAttribute('aria-label','Code du pilote à 8 chiffres')
    els.apiKey.inputMode = 'numeric'
    els.apiKey.maxLength = 8
    els.footNote.textContent = SESSION_NOTE
    els.planChip.textContent = 'Pilote local'
    openPanel()
    els.apiKey.focus()
  }
  window.addEventListener('pagehide', () => disconnect({ focus: false }))
}

window.__whisper = state.demo ? {
  state, handleIncoming, triggerEcho, openPanel, closePanel, switchTab, openDetail,
  sampleIncoming, freezeEcho, syncIndicators, renderList
} : { state }
