// Parcours du client réel avec DOM et horloge simulés. Aucun navigateur ni réseau.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { resumeXp } from '../modules/joyaux-awen-primal/joyaux.mjs'
import { generateApiKey } from '../src/security.mjs'

const source = readFileSync(new URL('../public/whisper.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')

function demo(search = '?demo=1', sample = false, runtime = {}) {
  let next = 0
  const timers = new Map()
  const elements = new Map()
  const requests = []
  const $ = selector => elements.get(selector)
  function element() {
    const actions = new Map()
    const classes = new Set()
    return {
      children: [], dataset: {}, hidden: false, style: { setProperty(name, value) { this[name] = value } },
      classList: {
        add: cls => classes.add(cls), remove: cls => classes.delete(cls),
        toggle: (cls, active) => active ? classes.add(cls) : classes.delete(cls),
        contains: cls => classes.has(cls)
      },
      setAttribute(key, value) { this[key] = String(value) },
      removeAttribute(key) { delete this[key] },
      append(...children) { this.children.push(...children) },
      replaceChildren(...children) { this.children = children },
      focus() { document.activeElement = this },
      querySelectorAll: () => [], querySelector: () => null,
      addEventListener(type, action) { actions.set(type, action) },
      async fire(type, key) {
        assert.ok(actions.has(type), 'Gestionnaire manquant ' + type)
        let prevented = false
        await actions.get(type)({
          target: this, currentTarget: this, key,
          preventDefault() { prevented = true }, stopPropagation() {}
        })
        return prevented
      },
      click() { this.focus(); return this.fire('click') }
    }
  }
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) elements.set('#' + id, element())
  const rings = [element(), element(), element()]
  const wash = element()
  $('#sonar').querySelectorAll = selector => selector === '.ring' ? rings : [...rings, wash]
  $('#sonar').querySelector = selector => selector === '.screen-wash' ? wash : null
  const document = Object.assign(element(), {
    body: element(), querySelector: $, createElement: element, createTextNode: text => text
  })
  const window = element()
  if (sample) window.__WHISPER_SAMPLE__ = {}
  runInNewContext(source, {
    window, document, location: { search }, URLSearchParams,
    localStorage: { getItem: () => null },
    fetch: async url => { requests.push(url); return { ok: false } },
    setTimeout(fn, ms) { timers.set(++next, { fn, ms }); return next },
    clearTimeout: id => timers.delete(id), AbortSignal, AbortController, ...runtime
  }, { filename: 'public/whisper.js', timeout: 1000 })
  return {
    ...window.__whisper, $, document, requests, window,
    toolbar: text => document.body.children.find(e => e.className === 'sample-bar')
      .children.find(e => e.textContent === text),
    buttons: () => $('#notif-list').children.map(li => li.children[0]),
    async send(text) {
      $('#chat-input').value = text
      await $('#chat-form').fire('submit')
      const last = window.__whisper.state.chat.at(-1)
      assert.equal(last.role, 'bot')
      return last.text
    },
    advance() {
      for (const [id, t] of [...timers].sort((a, b) => a[1].ms - b[1].ms)) {
        if (timers.delete(id)) t.fn()
      }
    }
  }
}

test('Le mode démo est explicite sur le serveur et automatique dans l’échantillon', () => {
  const live = demo('?state=open')
  assert.equal(live.state.demo, false)
  assert.equal(live.state.panelOpen, false)
  for (const d of [demo('?demo=1&state=open'), demo('?state=open', true)]) {
    assert.equal(d.state.demo, true)
    assert.equal(d.state.panelOpen, true)
    assert.equal(d.state.detailId, 'ntf_demo_cline')
    assert.ok(d.state.notifications.every(n => !n.deep_link && !('lat' in n.data) && !('lon' in n.data)))
  }
})

test('La commande /read en démo cible une seule alerte et le compteur suit', async () => {
  const d = demo('?state=chat', true)
  assert.match(await d.send('/help'), /\/read <id>/)
  assert.doesNotMatch(await d.send('/status'), /Version\s*:\s*\d/)
  const n = d.sampleIncoming()
  const second = d.sampleIncoming()
  assert.ok((await d.send('/list')).includes(n.id))
  assert.match(await d.send('/read'), /Usage/)
  assert.match(await d.send('/read absent'), /Introuvable/)
  assert.match(await d.send('/read ntf_demo_'), /ambigu/i)
  assert.equal(d.$('#tab-badge').textContent, '2')
  assert.match(await d.send('/read ' + n.id), /^Lu ·/)
  assert.equal(n.read, true)
  const firstRead = n.read_at
  assert.ok(Date.parse(firstRead))
  await d.send('/read ' + n.id)
  assert.equal(n.read_at, firstRead)
  assert.equal(second.read, false)
  assert.equal(d.$('#tab-badge').textContent, '1')
  await d.send('/read ' + second.id)
  assert.equal(d.$('#tab-badge').hidden, true)
  assert.match(await d.send('/status'), /Non-lus : 0/)
  assert.deepEqual(d.requests, [])
})

for (const view of ['chat', 'open']) {
  test('Après ' + view + ', une alerte ouvre la liste et préserve les non-lus', async () => {
    const d = demo('?state=' + view, true)
    const { $, document } = d
    await $('#panel-close').click()
    const n = d.sampleIncoming()
    d.advance()
    assert.equal(d.state.panelOpen, false)
    assert.equal($('#echo-beacon').hidden, false)
    await $('#echo-beacon').click()
    assert.equal(d.state.panelOpen, true)
    assert.equal(d.state.tab, 'notifications')
    assert.equal(d.state.detailId, null)
    assert.equal($('#view-notifications').hidden, false)
    assert.equal($('#list-view').hidden, false)
    assert.equal($('#detail-view').hidden, true)
    assert.equal(n.read, false)
    assert.equal(document.activeElement.dataset.id, n.id)
    await document.fire('keydown', 'Escape')
    assert.equal(document.activeElement, $('#echo-beacon'))
    await $('#echo-beacon').click()
    await d.buttons()[0].click()
    assert.equal(n.read, true)
    await $('#detail-back').click()
    assert.equal(document.activeElement, d.buttons()[0])
    await $('#mark-all').click()
    await $('#panel-close').click()
    assert.equal(document.activeElement, $('#whisper-tab'))
  })
}

test('Le clavier active les onglets avec un seul arrêt de tabulation', async () => {
  const d = demo()
  await d.$('#whisper-tab').click()
  const a = d.$('#tab-notifications')
  const b = d.$('#tab-chat')
  for (const [from, key, to] of [[a, 'ArrowRight', b], [b, 'ArrowRight', a],
    [a, 'ArrowLeft', b], [b, 'Home', a], [a, 'End', b]]) {
    assert.ok(await from.fire('keydown', key))
    assert.equal(d.document.activeElement, to)
    assert.equal(to.tabIndex, 0)
    assert.equal(from.tabIndex, -1)
    assert.equal(to['aria-selected'], 'true')
    assert.equal(from['aria-selected'], 'false')
    assert.equal(d.$('#view-chat').hidden, to !== b)
  }
  assert.equal(await b.fire('keydown', 'Tab'), false)
})

test('Réinitialiser annule le scénario en attente, efface le chat et permet un nouveau cycle', async () => {
  for (const state of ['flash', 'beacon', 'open', 'chat']) {
    const d = demo('?state=' + state, true)
    const count = d.state.notifications.length
    for (let i = 0; i < 2; i++) {
      await d.toolbar('Chat').click()
      await d.send('/echo brouillon')
      d.$('#chat-input').value = 'texte non envoyé'
      await d.toolbar('Réinitialiser').click()
      d.advance()
      d.advance()
      assert.equal(d.state.panelOpen, false)
      assert.equal(d.state.detailId, null)
      assert.equal(d.state.tab, 'notifications')
      assert.equal(d.state.chat.length, 1)
      assert.equal(d.$('#chat-input').value, '')
      assert.equal(d.state.notifications.length, count)
      assert.equal(d.state.known.size, count)
      assert.equal(d.$('#echo-beacon').hidden, true)
      assert.equal(d.$('#sonar').classList.contains('is-active'), false)
      await d.toolbar('Écho flash').click()
      d.advance()
      assert.equal(d.$('#echo-beacon').hidden, false)
    }
  }
})

test('Le flash figé se réanime et le reset efface aussi le contenu du détail masqué', async () => {
  const d = demo('?state=flash', true)
  const parts = d.$('#sonar').querySelectorAll('.ring, .screen-wash')
  d.advance()
  assert.ok(parts.every(part => part.style.animationPlayState === 'paused'))
  await d.toolbar('Écho flash').click()
  assert.ok(parts.every(part => part.style.animationPlayState === '' && part.style.animationDelay === ''))
  d.advance()
  assert.equal(d.$('#echo-beacon').hidden, false)
  await d.toolbar('Chat').click()
  await d.send('/echo mon message')
  await d.toolbar('Ouvrir').click()
  await d.document.activeElement.click()
  assert.equal(d.$('#detail-body').textContent, 'mon message')
  await d.toolbar('Réinitialiser').click()
  assert.equal(d.$('#detail-body').textContent, '')
})

test('Reprise — plusieurs pages, événement en vol, doublon et états synchronisés', async () => {
  const pages = []
  let stream
  class Events {
    constructor() { stream = this; this.listeners = new Map() }
    addEventListener(type, callback) { this.listeners.set(type, callback) }
    emit(type, payload) { return this.listeners.get(type)({data: JSON.stringify(payload)}) }
    close() {}
  }
  const item = i => ({id:'evt-' + i, source:'hermes', title:'Alerte', body:'test', level:'info',
    read:false, created_at:new Date(1700000000000 + i).toISOString()})
  const ok = value => ({ok:true, json:async()=>value})
  let tickets = 0
  const d = demo('',false,{
    EventSource:Events,
    fetch:async url=>{
      if (url === '/v1/me') return ok({key:{name:'demo'}})
      if (url === '/v1/stream/ticket') {
        if (++tickets === 2) throw new Error('coupure temporaire')
        return ok({ticket:'temp'})
      }
      pages.push(url)
      if (tickets === 1) return ok({items:[item(0),item(1)]})
      if (!url.includes('cursor=')) return ok({items:Array.from({length:100},(_,i)=>item(i+2)),next_cursor:'2'})
      stream.emit('notification',item(102))
      stream.emit('notification',item(101))
      stream.emit('notification.updated',{...item(20),read:true})
      stream.emit('notification.updated',{...item(21),dismissed_at:'now'})
      return ok({items:[{...item(1),read:true}]})
    }})
  const tick = () => new Promise(done=>setImmediate(done))
  d.$('#api-key').value = generateApiKey().token
  await d.$('#connect-btn').click()
  await tick()
  await stream.emit('ready')
  assert.equal(d.state.notifications.length,2)
  const old = stream
  stream.onerror()
  d.advance(); await tick()
  assert.equal(tickets,2)
  assert.equal(d.$('#live-dot').dataset.state,'connecting')
  assert.equal(d.state.stale,true)
  assert.match(d.$('#foot-note').textContent, /Données anciennes/)
  assert.ok(d.$('#mark-all').hidden)
  d.advance(); await tick()
  assert.equal(tickets,3)
  await stream.emit('ready')
  old.emit('notification',item(999))
  assert.equal(d.$('#live-dot').dataset.state,'on')
  assert.equal(d.state.stale,false)
  assert.equal(pages.length,3)
  assert.match(pages.at(-1),/cursor=2/)
  const map = new Map(d.state.notifications.map(item=>[item.id,item]))
  assert.equal(map.size,101)
  assert.equal(d.state.notifications.length,map.size)
  assert.ok(map.get('evt-20').read && map.get('evt-1').read)
  assert.ok(!map.has('evt-21') && !map.has('evt-0') && !map.has('evt-999'))
  assert.ok(map.has('evt-102'))
  assert.equal(d.state.panelOpen,false)
  stream.emit('notifications.read_all',{})
  assert.ok(d.state.notifications.every(n=>n.read))
})

test('Aucune relecture ni écriture de clé héritée, même avec stockage bloqué', async () => {
  for (const blocked of [false, true]) {
    const operations = []
    const d = demo('', false, { localStorage: {
      getItem() { operations.push('lecture'); return generateApiKey().token },
      setItem() { operations.push('écriture') },
      removeItem(key) {
        operations.push(key)
        if (blocked) throw new Error('Stockage indisponible')
      }
    } })
    assert.deepEqual(operations, ['whisper-echo.key'])
    assert.equal(d.$('#connect-box').hidden, false)
    assert.equal(d.$('#disconnect-btn').hidden, true)
    for (const value of ['wadm_test', 'clé invalide', '']) {
      d.$('#api-key').value = value
      await d.$('#connect-btn').click()
      assert.equal(d.$('#api-key').value, '')
    }
    assert.deepEqual(d.requests, [])
    assert.equal('key' in d.state, false)
    assert.equal(d.$('#demo-xp').hidden, true)
    assert.equal(d.$('#whisper-tab').style['--xp'], undefined)
  }
})

test('Exemple JOYAUX purement fictif conforme au module, sans stockage ni requête', () => {
  const expected = resumeXp({ xp: 350 })
  for (const sample of [true, false]) {
    const operations = []
    const d = demo('?demo=1', sample, {localStorage: {
      getItem() { operations.push('lecture') }, removeItem() { operations.push('suppression') },
      setItem() { operations.push('écriture') }
    }})
    const text = d.$('#demo-xp').textContent
    assert.match(text, /Exemple fictif/)
    assert.ok(text.includes(expected.joyau) && text.includes(expected.xp + ' XP'))
    assert.equal(d.$('#whisper-tab').style['--xp'], String(expected.pct_palier))
    assert.equal(d.$('#whisper-tab').title, text)
    assert.equal(d.$('#disconnect-btn').hidden, true)
    assert.deepEqual(d.requests, [])
    assert.deepEqual(operations, [])
  }
})

function banc({ intercept } = {}) {
  const streams = [], requests = [], writes = []
  const initial = { id: 'rc2-message', source: 'hermes', title: 'Tâche de test', body: 'Résultat de test',
    level: 'info', created_at: new Date().toISOString(), data: { etat: 'test' },
    read: true, deep_link: 'https://example.invalid/test' }
  const ok = value => ({ ok: true, json: async () => value })
  class Stream {
    constructor() { streams.push(this); this.listeners = new Map() }
    addEventListener(type, callback) { this.listeners.set(type, callback) }
    emit(type, payload = {}) { return this.listeners.get(type)({ data: JSON.stringify(payload) }) }
    close() { this.closed = true }
  }
  const d = demo('', false, {
    EventSource: Stream,
    localStorage: { setItem: () => writes.push('écriture'), removeItem() {} },
    fetch: async (url, options) => {
      requests.push({url, options})
      const response = intercept?.(url, options, initial)
      if (response) return response
      if (url === '/v1/me') return ok({key: {name:'Atelier', scopes:['stream','notify:read','notify:write','chat']}})
      if (url === '/v1/stream/ticket') return ok({ticket:'temporaire'})
      if (url === '/v1/notifications?limit=100') return ok({items:[initial]})
      if (url === '/v1/chat') return ok({reply:'Message reçu'})
      throw new Error('Requête imprévue ' + url)
    }
  })
  async function connect() {
    if (!d.state.panelOpen) await d.$('#whisper-tab').click()
    const key = generateApiKey().token
    d.$('#api-key').value = key
    await d.$('#connect-btn').click()
    assert.equal(d.$('#api-key').value, '')
    assert.equal(JSON.stringify(d.state).includes(key), false)
    assert.ok(requests.at(-1).options.headers.authorization === 'Bearer ' + key)
    return streams.at(-1)
  }
  return { ...d, streams, requests, writes, connect }
}

for (const sortie of ['bouton', 'pagehide']) {
  test('Fin de session par ' + sortie + ' — nettoyage et rejet des événements retardés', async () => {
    const d = banc()
    const stream = await d.connect()
    await stream.emit('ready')
    assert.ok(d.state.connected)
    assert.equal(d.$('#disconnect-btn').hidden, false)
    assert.deepEqual(d.writes, [])
    assert.equal(d.$('#demo-xp').hidden, true)
    assert.equal(d.$('#whisper-tab').dataset.example, undefined)
    assert.ok(!('key' in d.state) && !('es' in d.state) && !('me' in d.state))
    assert.equal(d.sampleIncoming, undefined)
    await d.buttons()[0].click()
    assert.equal(d.$('#detail-body').textContent, 'Résultat de test')
    await d.$('#tab-chat').click()
    d.$('#chat-input').value = 'Brouillon'
    const before = d.requests.length
    if (sortie === 'bouton') {
      await d.$('#disconnect-btn').click()
      assert.equal(d.document.activeElement, d.$('#api-key'))
    } else await d.window.fire('pagehide')
    assert.ok(stream.closed)
    assert.ok(d.requests.every(r => r.options.signal.aborted))
    stream.onerror()
    stream.emit('notification', {id:'ancien'})
    d.advance()
    assert.equal(d.requests.length, before)
    assert.equal(d.state.connected, false)
    assert.equal(d.state.notifications.length, 0)
    assert.equal(d.state.known.size, 0)
    assert.equal(d.buttons().length, 0)
    assert.equal(d.$('#chat-input').value, '')
    assert.equal(d.$('#detail-body').textContent, '')
    assert.equal(d.$('#detail-link').href, undefined)
    assert.equal(d.$('#detail-data').textContent, '')
    assert.equal(d.$('#connect-box').hidden, false)
    assert.equal(d.$('#live-dot').dataset.state, 'off')
    assert.equal(d.$('#disconnect-btn').hidden, true)
    assert.equal(d.$('#echo-beacon').hidden, true)
    assert.ok(!d.requests.some(r => r.url === '/xp.json'))
  })
}

test('Déconnexion durant un appel chat, une réponse tardive ne traverse pas la nouvelle session', async () => {
  let reply
  const d = banc({intercept(url) {
    if (url === '/v1/chat') return new Promise(resolve => { reply = resolve })
  }})
  await (await d.connect()).emit('ready')
  await d.$('#tab-chat').click()
  d.$('#chat-input').value = 'Test de la première session'
  await d.$('#chat-form').fire('submit')
  assert.equal(d.state.chat.length, 1)
  await d.$('#disconnect-btn').click()
  await (await d.connect()).emit('ready')
  reply({ok:true, json:async()=>({reply:'ancienne réponse'})})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(d.state.chat.length, 0)
  assert.equal(d.$('#chat-scroll').children.length, 0)
  assert.ok(d.state.connected)
})

test('Reconnexion annulée et refus définitif — aucune relance sans action', async () => {
  for (const failure of [401,403,503]) {
    const d = banc({intercept: () => ({ok:false, status:failure, json:async()=>({})})})
    await d.connect()
    if (failure === 503) await d.$('#disconnect-btn').click()
    d.advance()
    assert.equal(d.requests.length, 1)
    assert.equal(d.streams.length, 0)
    assert.deepEqual(d.writes, [])
    assert.equal(d.$('#connect-box').hidden, false)
    assert.equal(d.$('#api-key').value, '')
  }
})

// Le serveur diffuse le changement SSE avant que la réponse HTTP arrive au client.
async function avecReponseRetardee(chemin, methode) {
  const attente = Promise.withResolvers()
  const d = banc({ intercept(url, options) {
    if (url === chemin && options.method === methode) return attente.promise
  } })
  const flux = await d.connect()
  await flux.emit('ready')
  const alerte = {id:'n1', source:'cline', title:'À lire', read:false, created_at:new Date().toISOString()}
  flux.emit('notification', alerte)
  const retrouver = id => d.state.notifications.find(n => n.id === id)
  const ouvrir = id => d.buttons().find(b => b.dataset.id === id).click()
  async function terminer(valeur) {
    assert.ok(d.requests.some(r => r.url === chemin && r.options.method === methode))
    attente.resolve({ok:true, json:async()=>valeur})
    await new Promise(resolve => setImmediate(resolve))
  }
  return { d, flux, alerte, retrouver, ouvrir, terminer }
}

test('Tout lu — une nouvelle alerte et une relecture SSE survivent à la réponse HTTP tardive', async () => {
  const { d, flux, alerte, retrouver, terminer } = await avecReponseRetardee('/v1/notifications/read-all', 'POST')
  flux.emit('notification', {...alerte, id:'n0'})
  const action = d.$('#mark-all').click()
  flux.emit('notifications.read_all')
  assert.ok(retrouver('n1').read)
  flux.emit('notification', {...alerte, id:'n2'})
  flux.emit('notification.updated', {...alerte, read:false})
  await terminer({updated:2})
  await action
  assert.equal(retrouver('n2').read, false)
  assert.equal(retrouver('n1').read, false)
  assert.equal(retrouver('n0').read, true)
  assert.equal(d.$('#tab-badge').textContent, '2')
})

test('Tout lu — sans confirmation SSE, la réponse couvre uniquement les références initiales', async () => {
  const { d, flux, alerte, retrouver, terminer } = await avecReponseRetardee('/v1/notifications/read-all', 'POST')
  const action = d.$('#mark-all').click()
  flux.emit('notification', {...alerte, id:'n2'})
  await terminer({updated:1})
  await action
  assert.equal(retrouver('n1').read, true)
  assert.equal(retrouver('n2').read, false)
})

test('Lecture individuelle — la réponse du PATCH ne ressuscite pas une alerte rejetée', async () => {
  const { d, flux, alerte, retrouver, ouvrir, terminer } = await avecReponseRetardee('/v1/notifications/n1', 'PATCH')
  await ouvrir('n1')
  flux.emit('notification.updated', {...alerte, read:true})
  flux.emit('notification.updated', {...alerte, read:true, dismissed_at:'now'})
  assert.equal(retrouver('n1'), undefined)
  await terminer({...alerte, read:true})
  assert.equal(retrouver('n1'), undefined)
  assert.equal(d.state.detailId, null)
})

test('Rejet individuel — un rétablissement SSE et le nouveau détail restent visibles après DELETE', async () => {
  const { d, flux, alerte, retrouver, ouvrir, terminer } = await avecReponseRetardee('/v1/notifications/n1', 'DELETE')
  flux.emit('notification.updated', {...alerte, read:true})
  await ouvrir('n1')
  await d.$('#detail-dismiss').click()
  flux.emit('notification.updated', {...alerte, dismissed_at:'now'})
  flux.emit('notification.updated', {...alerte, dismissed_at:null})
  await ouvrir('rc2-message')
  await terminer({...alerte, dismissed_at:'now'})
  assert.equal(retrouver('n1')?.read, false)
  assert.equal(d.state.detailId, 'rc2-message')
})

test('Le verre sur demande reste limité à la démo et réversible', async () => {
  const d=demo()
  await d.toolbar('Aperçu verre').click()
  assert.equal(d.document.body.dataset.glassPreview,'on')
  assert.equal(d.state.panelOpen,true)
  await d.toolbar('Style système').click()
  assert.equal(d.document.body.dataset.glassPreview,undefined)
  await d.toolbar('Aperçu verre').click()
  await d.toolbar('Réinitialiser').click()
  assert.equal(d.document.body.dataset.glassPreview,undefined)
  assert.equal(d.state.panelOpen,false)
  assert.equal(d.requests.length,0)
})
