// QA facultative. Puppeteer fourni par le banc, absent des dépendances du produit.
// Un navigateur temporaire, aucun profil personnel. Les données sont synthétiques.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startServer, request, createKey } from '../test/helpers.mjs'

const require = createRequire(import.meta.url)
const puppeteer = require('puppeteer')
const output = process.env.WHISPER_QA_ARTIFACTS
if (output) await mkdir(output, {recursive:true})
const s = await startServer()
let browser
let stage = 'initialisation'
const proof = {}
const errors = []
try {
  browser = await puppeteer.launch({headless:true, executablePath:process.env.WHISPER_QA_BROWSER || undefined,
    args:['--disable-background-networking','--disable-sync','--no-first-run']})
  proof.browser = await browser.version()
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror', err => errors.push(err.name))
  const snap = async name => {
    if (output) await page.screenshot({path:join(resolve(output),name+'.png')})
  }
  stage = 'matériaux et préférences'
  await page.setViewport({width:390,height:844,deviceScaleFactor:1})
  await page.goto(s.base+'/?demo=1&state=open')
  const style=()=>page.evaluate(()=>{
    const css=getComputedStyle(document.getElementById('whisper-panel'))
    return {reduction:matchMedia('(prefers-reduced-transparency: reduce)').matches,
      contraste:matchMedia('(prefers-contrast: more)').matches,filter:css.backdropFilter,fill:css.backgroundColor}
  })
  proof.systeme=await style()
  const emu=await page.createCDPSession()
  const media=async (value,contrast='no-preference')=>emu.send('Emulation.setEmulatedMedia',{features:[
    {name:'prefers-reduced-transparency',value},{name:'prefers-contrast',value:contrast}]})
  await media('reduce')
  proof.repli=await style()
  assert.equal(proof.repli.filter,'none')
  await page.keyboard.press('Escape')
  await page.click('.preview-material')
  await page.waitForSelector('#notif-list',{visible:true})
  proof.apercu=await style()
  assert.ok(proof.apercu.filter.includes('blur(30px)'))
  await media('reduce','more')
  assert.equal((await style()).filter,'none')
  await media('no-preference')
  proof.verre=await style()
  assert.ok(proof.verre.filter.includes('blur(30px)'))
  for (const [width,height] of [[360,800],[390,844],[1440,900]]) {
    stage = 'démo '+width
    await page.setViewport({width,height,deviceScaleFactor:1})
    await page.goto(s.base+'/?demo=1&state=open')
    await page.waitForSelector('#detail-title',{visible:true})
    await page.waitForFunction(()=>getComputedStyle(document.getElementById('whisper-panel')).opacity==='1'
      && !document.getElementById('whisper-panel').getAnimations().some(a=>a.playState==='running'))
    const dims=await page.evaluate(()=>{
      const box=id=>document.getElementById(id).getBoundingClientRect()
      const p=box('whisper-panel')
      const b=box('mark-all')
      const c=box('tab-chat')
      return {panel:[p.x,p.y,p.width,p.height].map(Math.round),overflow:document.documentElement.scrollWidth>innerWidth,
        visible:p.x>=0 && p.y>=0 && p.right<=innerWidth+0.5 && p.bottom<=innerHeight+0.5,
        tabs:c.right<=b.left+1 && b.right<=p.right+1, source:document.querySelector('#detail-source').textContent}
    })
    proof['viewport'+width]=dims
    const gap=await page.evaluate(()=>document.querySelector('.detail-meta').getBoundingClientRect().top-document.querySelector('#detail-back').getBoundingClientRect().bottom)
    assert.ok(gap>=6)
    proof['viewport'+width].retourEspace=gap
    assert.ok((await style()).filter.includes('blur(30px)'))
    await snap('detail-'+width)
    assert.equal(dims.source,'cline')
    assert.ok(dims.visible && dims.tabs && !dims.overflow)
    await page.click('#detail-back')
    await page.focus('#tab-notifications')
    await page.keyboard.press('ArrowRight')
    assert.ok(await page.$eval('#tab-chat',el=>el.getAttribute('aria-selected')==='true'))
    assert.equal(await page.evaluate(()=>document.activeElement.id),'tab-chat')
    await page.keyboard.press('Home')
    assert.equal(await page.evaluate(()=>document.activeElement.id),'tab-notifications')
    await page.keyboard.press('End')
    assert.equal(await page.evaluate(()=>document.activeElement.id),'tab-chat')
    await page.keyboard.press('Escape')
    await page.evaluate(()=>window.__whisper.sampleIncoming())
    await page.waitForSelector('#echo-beacon',{visible:true})
    assert.ok(await page.$eval('#whisper-panel',el=>el.hidden))
    await page.click('#echo-beacon')
    await page.waitForSelector('#notif-list',{visible:true})
    assert.ok(await page.$eval('#view-chat',el=>el.hidden))
    await page.waitForFunction(()=>!document.getElementById('whisper-panel').getAnimations().some(a=>a.playState==='running'))
    await snap('liste-'+width)
  }
  await emu.send('Emulation.setEmulatedMedia',{features:[]})
  await emu.detach()
  stage='mouvement réduit'
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
  await page.goto(s.base+'/?demo=1&state=beacon')
  await page.waitForSelector('#echo-beacon',{visible:true})
  proof.reduced=await page.$eval('.sonar .ring-1',el=>getComputedStyle(el).animationName)
  assert.equal(proof.reduced,'none')
  stage='navigation au clavier'
  const focusId=()=>page.evaluate(()=>document.activeElement.id)
  await page.keyboard.press('Tab')
  assert.equal(await focusId(),'echo-beacon')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#notif-list',{visible:true})
  const focused=await page.evaluate(()=>document.activeElement.dataset.id)
  assert.ok(focused && await page.evaluate(()=>document.activeElement.matches('.notif-item.is-unread')
    && document.querySelector('#detail-view').hidden))
  await page.keyboard.press('Space')
  await page.waitForSelector('#detail-view',{visible:true})
  assert.equal(await page.evaluate(()=>window.__whisper.state.detailId),focused)
  assert.equal(await focusId(),'detail-back')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),focused)
  await page.keyboard.press('Escape')
  assert.ok(await page.$eval('#whisper-panel',el=>el.hidden))
  assert.equal(await focusId(),'whisper-tab')
  proof.clavier='bulle, liste, détail, retour, Échap et focus restauré'
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'no-preference'}])
  stage='connexion'
  // Conserver des compteurs seulement, jamais les URL de tickets ni les en-têtes.
  let xpGets=0, apiCalls=0, streams=0
  const observe=request=>{
    const path=new URL(request.url()).pathname
    if (request.method()==='GET' && path==='/xp.json') xpGets++
    if (path.startsWith('/v1/')) apiCalls++
  }
  page.on('request',observe)
  s.app.server.on('request',(req,res)=>{
    if (new URL(req.url,s.base).pathname==='/v1/stream') {
      streams++
      res.once('close',()=>{streams--})
    }
  })
  const assertStreamClosed=async()=>{
    for(let k=0;streams && k<100;k++) await delay(25)
    assert.equal(streams,0,'Flux SSE encore ouvert')
  }
  const assertPrivate=async target=>{
    assert.ok(await target.evaluate(()=>{
      const state=window.__whisper.state
      const xp=document.getElementById('demo-xp')
      return !state.demo && xp.hidden && !xp.textContent.trim()
        && !('key' in state) && !('es' in state) && !document.getElementById('api-key').value
        && [localStorage,sessionStorage].every(storage=>!storage.getItem('whisper-echo.key')
          && !Object.entries(storage).some(([k,v])=>/wsk_[0-9a-f]{10}\./i.test(k+v)))
    }),'Clé conservée ou XP de démo exposée en mode normal')
  }
  const assertSignedOut=async()=>{
    await page.waitForSelector('#api-key',{visible:true})
    await assertPrivate(page)
    assert.ok(await page.evaluate(()=>{
      const state=window.__whisper.state
      const el=id=>document.getElementById(id)
      return !state.connected && !state.me && !state.notifications.length && !state.chat.length
        && !state.known.size && !state.detailId && el('live-dot').dataset.state==='off'
        && el('disconnect-btn').hidden && el('detail-view').hidden && el('echo-beacon').hidden
        && !el('chat-input').value && !el('detail-link').hasAttribute('href')
        && ['notif-list','detail-title','detail-body','detail-data','chat-scroll'].every(id=>!el(id).textContent.trim())
    }),'Session ou données encore visibles')
    await assertStreamClosed()
  }
  const {token}=await createKey(s.base,{plan:'business',name:'Banc local'})
  const emit=async (i,source='hermes') => {
    const a=await request(s.base,'/v1/ingest/'+source,{method:'POST',token,
      headers:{'Idempotency-Key':source+':qa:'+i},body:{title:'Tâche '+i,message:'Tests locaux '+i,level:'info'}})
    assert.equal(a.status,201)
    return a.json.id
  }
  await page.goto(s.base+'/')
  await page.click('#whisper-tab')
  await page.waitForSelector('#api-key',{visible:true})
  await page.type('#api-key',token)
  await page.click('#connect-btn')
  const on=()=>page.waitForFunction(()=>document.querySelector('#live-dot').dataset.state==='on')
  await on()
  await assertPrivate(page)
  assert.equal(streams,1)
  stage='clé volatile au rechargement'
  const beforeReload=apiCalls
  await page.reload()
  await page.click('#whisper-tab')
  await assertSignedOut()
  assert.equal(apiCalls,beforeReload,'Reconnexion automatique après rechargement')
  proof.cleVolatile='aucune reprise automatique, saisie vide, ancien flux fermé'
  await page.type('#api-key',token)
  await page.keyboard.press('Enter')
  await on()
  await assertPrivate(page)
  await page.click('#panel-close')
  const first=await emit(1)
  await page.waitForSelector('#sonar.is-active')
  assert.ok(await page.$eval('#whisper-panel',el=>el.hidden))
  await page.waitForSelector('#echo-beacon',{visible:true})
  assert.ok(await page.$eval('#whisper-panel',el=>el.hidden))
  proof.sonar='panneau fermé avant clic'
  stage='interruption du flux'
  const sever=async()=>{
    await page.setOfflineMode(true)
    // Interrompre seulement les connexions du serveur de test.
    s.app.server.closeAllConnections()
    await page.waitForFunction(()=>document.querySelector('#live-dot').dataset.state!=='on')
  }
  await sever()
  const during=await emit(2,'cline')
  await page.setOfflineMode(false)
  await on()
  const last=await emit(3)
  await page.waitForFunction(id=>window.__whisper.state.notifications.some(n=>n.id===id),{},last)
  const seen=await page.evaluate(()=>window.__whisper.state.notifications.map(n=>n.id))
  proof.reprise=seen.length
  assert.deepEqual(seen.sort(),[first,during,last].sort())
  stage='pagination et états'
  await sever()
  const expected=[first,last]
  for(let i=4;i<=123;i++) expected.push(await emit(i))
  expected.sort()
  assert.equal(new Set(expected).size,122)
  const update=(id,body)=>request(s.base,'/v1/notifications/'+id,{method:'PATCH',token,body})
  assert.equal((await update(first,{read:true})).status,200)
  assert.equal((await update(during,{dismissed:true})).status,200)
  await page.setOfflineMode(false)
  await on()
  const result=await page.evaluate((id,gap)=>{
    const a=window.__whisper.state.notifications
    return {total:a.length,unique:new Set(a.map(n=>n.id)).size,lu:a.find(n=>n.id===id)?.read,
      rejete:!a.some(n=>n.id===gap),ouvert:window.__whisper.state.panelOpen}
  },first,during)
  proof.pagination=result
  assert.deepEqual(result,{total:122,unique:122,lu:true,rejete:true,ouvert:false})
  // Relire indépendamment les deux pages de l'API, sans réutiliser la liste du client.
  const serverIds=[]
  let cursor=null
  for(let k=0;k<2;k++){
    const path='/v1/notifications?limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):'')
    const {status,json}=await request(s.base,path,{token})
    assert.equal(status,200)
    serverIds.push(...json.items.map(item=>item.id))
    cursor=json.next_cursor
    assert.equal(Boolean(cursor),k===0)
  }
  assert.deepEqual(serverIds.sort(),expected)
  assert.deepEqual(await page.evaluate(()=>window.__whisper.state.notifications.map(n=>n.id).sort()),expected)
  await page.waitForSelector('#echo-beacon',{visible:true})
  await page.click('#echo-beacon')
  await page.waitForSelector('#notif-list',{visible:true})
  assert.deepEqual(await page.$$eval('#notif-list .notif-item',items=>items.map(el=>el.dataset.id).sort()),expected)
  proof.identifiants={attendus:expected.length,api:serverIds.length,client:result.total,egaliteApiClientListe:true}
  await page.click('#mark-all')
  await page.waitForFunction(()=>window.__whisper.state.notifications.every(n=>n.read))
  const current=await request(s.base,'/v1/notifications?unread=1',{token})
  assert.equal(current.json.items.length,0)
  proof.nonLues=0
  stage='déconnexion explicite'
  await page.click('#notif-list .notif-item')
  await page.waitForSelector('#detail-view',{visible:true})
  assert.ok(await page.$eval('#detail-title',el=>el.textContent.length>0))
  await page.click('#tab-chat')
  await page.type('#chat-input','Brouillon de test')
  assert.equal(streams,1)
  await page.click('#disconnect-btn')
  await assertSignedOut()
  assert.equal(await focusId(),'api-key')
  const atLogout=apiCalls
  await emit(124)
  await assertSignedOut()
  assert.equal(apiCalls,atLogout)
  proof.deconnexion='flux fermé, liste, détail et brouillon effacés, focus sur la saisie'
  stage='lecture seule'
  const ro = await createKey(s.base,{name:'Observateur',scopes:['notify:read','notify:write','stream']})
  const identity=s.core.resolveIdentity(ro.token).identity
  // Le banc alimente directement une boîte de test, sans commande de l’utilisateur.
  s.core.createNotification(identity,{source:'hermes',title:'À consulter',body:'Événement fictif'})
  s.core.store.run('UPDATE api_keys SET scopes = ? WHERE id = ?', [JSON.stringify(['notify:read','stream']), identity.id])
  const isolated=await browser.createBrowserContext()
  const readPage=await isolated.newPage()
  readPage.on('pageerror',err=>errors.push(err.name))
  readPage.on('request',observe)
  readPage.setDefaultTimeout(9000)
  await readPage.goto(s.base+'/')
  await readPage.click('#whisper-tab')
  await readPage.waitForSelector('#api-key',{visible:true})
  await readPage.type('#api-key',ro.token)
  await readPage.click('#connect-btn')
  await readPage.waitForSelector('#notif-list .notif-item',{visible:true})
  await assertPrivate(readPage)
  assert.equal(await readPage.$$eval('#notif-list .notif-item',nodes=>nodes.length),1)
  await readPage.click('#notif-list .notif-item')
  await readPage.waitForSelector('#detail-view',{visible:true})
  assert.equal(await readPage.$eval('#detail-title',el=>el.textContent),'À consulter')
  assert.ok(await readPage.evaluate(()=>['mark-all','tab-chat','detail-read','detail-dismiss'].every(id=>document.getElementById(id).hidden)))
  assert.equal((await request(s.base,'/v1/notifications?unread=1',{token:ro.token})).json.items.length,1)
  proof.lectureSeule='aucune écriture'
  await isolated.close()
  proof.xpGetHorsDemo=xpGets
  assert.equal(xpGets,0,'GET /xp.json en mode normal')
  stage='documentation mobile et bureau'
  proof.documentation=[]
  const docs=await browser.newPage()
  docs.on('pageerror',err=>errors.push(err.name))
  docs.on('console',msg=>{if (msg.type()==='error' && /Content Security Policy/i.test(msg.text())) errors.push('CSP')})
  for (const width of [390,1440]) {
    await docs.setViewport({width,height:820})
    await docs.goto(s.base+(width===390?'/docs':'/docs.html'))
    const result=await docs.evaluate(()=>{
      const footer=document.querySelector('footer')
      footer.scrollIntoView({behavior:'instant',block:'end'})
      return {width:innerWidth,bottom:footer.getBoundingClientRect().bottom<=innerHeight+1,
        scrollable:scrollY>0,overflow:document.documentElement.scrollWidth>innerWidth+1}
    })
    proof.documentation.push(result)
    assert.ok(result.bottom && result.scrollable && !result.overflow)
  }
  await docs.close()
  assert.equal(errors.length,0)
  console.log(JSON.stringify(proof))
} catch(err) {
  console.error(JSON.stringify({stage,proof,errors,reason:err.message.split('\n')[0].slice(0,130)}))
  process.exitCode=1
} finally { if(browser) await browser.close(); await s.close() }
