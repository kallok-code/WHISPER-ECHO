// Essai Chromium du pilote local. Aucun profil utilisateur, journal de page ou cliché.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const proof={status:'FAIL',views:[],pageErrors:0,cleanup:false}
const title='Essai du pilote'
let stage='dependencies',dir,browser,pilot,page

async function checkLayout(width,height) {
  stage='viewport-'+width
  await page.setViewport({width,height,deviceScaleFactor:1})
  await page.waitForFunction(()=>{
    const panel=document.querySelector('#whisper-panel')
    return !panel.hidden && !panel.getAnimations().some(a=>a.playState==='running')
  })
  const ok=await page.evaluate(()=>{
    const box=selector=>document.querySelector(selector).getBoundingClientRect()
    const panel=box('#whisper-panel')
    const inside=rect=>rect.width>0 && rect.height>0 && rect.left>=panel.left-1
      && rect.top>=panel.top-1 && rect.right<=panel.right+1 && rect.bottom<=panel.bottom+1
    const field=box('#api-key'),button=box('#connect-btn')
    return panel.left>=0 && panel.top>=0 && panel.right<=innerWidth+1 && panel.bottom<=innerHeight+1
      && document.documentElement.scrollWidth<=innerWidth && inside(field) && inside(button)
      && (field.right<=button.left || field.bottom<=button.top)
  })
  assert.ok(ok)
  proof.views.push([width,height])
}

async function open(width,height) {
  stage='start'
  const {openPilot}=await import('../src/pilot.mjs')
  pilot=await openPilot(dir)
  assert.ok(typeof pilot.code==='string' && /^\d{8}$/.test(pilot.code))
  const url=new URL(pilot.url)
  assert.ok(url.protocol==='http:' && url.hostname==='127.0.0.1' && url.port
    && url.pathname==='/' && url.search==='?pilot=1' && !url.hash && !url.username && !url.password)
  stage='pilot-ui'
  page=await browser.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror',()=>proof.pageErrors++)
  await page.setViewport({width,height,deviceScaleFactor:1})
  await page.goto(url.href,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('#api-key',{visible:true})
  assert.ok(await page.$eval('#api-key',el=>el.type==='password' && el.maxLength===8
    && el.inputMode==='numeric' && el.autocomplete==='off'))
  await checkLayout(width,height)
  await verifySignedOut()
}

async function verifyStorage() {
  // Ne renvoyer que des booléens, même sur un échec.
  const clean=await page.evaluate(async()=>{
    const field=document.querySelector('#api-key')
    return !field.value && !localStorage.length && !sessionStorage.length
      && !(await indexedDB.databases()).length && !(await caches.keys()).length
      && !document.cookie && !/wsk_[0-9a-f]{10}\./i.test(document.body.innerText)
  })
  assert.ok(clean)
}

async function verifySignedOut() {
  await page.waitForSelector('#api-key',{visible:true})
  await page.waitForFunction(()=>document.querySelector('#live-dot').dataset.state==='off'
    && !document.querySelector('#api-key').disabled && !document.querySelector('#connect-btn').disabled)
  assert.ok(await page.evaluate(()=>document.querySelector('#disconnect-btn').hidden
    && !document.querySelector('#notif-list').children.length
    && !document.querySelector('#detail-title').textContent.trim()))
  await verifyStorage()
}

async function pair(value,status) {
  stage=status===200?'valid-code':status===410?'used-code':'invalid-code'
  await page.type('#api-key',value)
  const [response]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname==='/v1/pilot/pair' && r.request().method()==='POST'),
    page.click('#connect-btn')
  ])
  assert.equal(response.status(),status)
  if(status!==200){
    await verifySignedOut()
    await page.waitForSelector('#toast.is-visible',{visible:true})
    return
  }
  stage='stream-ready'
  await page.waitForFunction(()=>document.querySelector('#live-dot').dataset.state==='on')
  await page.waitForSelector('#disconnect-btn',{visible:true})
  await verifyStorage()
}

async function verifyExample(id) {
  stage='visible-example'
  const selector='#notif-list .notif-item'
  await page.waitForSelector(selector,{visible:true})
  assert.ok(await page.$$eval(selector,(items,expectedId,expectedTitle)=>{
    const matches=items.filter(b=>b.querySelector('.notif-title')?.textContent===expectedTitle)
    if(matches.length!==1 || matches[0].dataset.id!==expectedId) return false
    const rect=matches[0].getBoundingClientRect()
    const middle=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)
    return !!middle && matches[0].contains(middle)
  },id,title))
}

async function disconnect() {
  stage='disconnect'
  await page.click('#disconnect-btn')
  await verifySignedOut()
  assert.equal((await page.browserContext().cookies()).length,0)
}

try {
  const puppeteer=createRequire(import.meta.url)('puppeteer')
  stage='browser'
  dir=await mkdtemp(join(tmpdir(),'whisper-pilot-ui-'))
  browser=await puppeteer.launch({headless:true,executablePath:process.env.WHISPER_QA_BROWSER||undefined,
    args:['--disable-background-networking','--disable-sync','--no-first-run','--no-proxy-server']})
  proof.browser=await browser.version()
  await open(390,844)
  const first=pilot.code
  const wrong=String((Number(first[0])+1)%10)+first.slice(1)
  await pair(wrong,401)
  proof.rejected=true
  await pair(first,200)
  stage='example'
  const example=await pilot.example()
  assert.ok(typeof example.id==='string' && /^[a-zA-Z0-9_-]+$/.test(example.id))
  await verifyExample(example.id)
  proof.liveExample=true
  await disconnect()
  await pair(first,410)
  proof.singleUse=true
  stage='restart'
  await page.close()
  await pilot.stop()
  pilot=null
  await open(1440,900)
  const next=pilot.code
  assert.ok(first!==next)
  proof.freshCode=true
  // Une fenêtre de 780 × 450 CSS mesure le repli de la mise en page, sans simuler le zoom natif.
  await checkLayout(780,450)
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1})
  await pair(first,401)
  proof.oldCodeRejected=true
  await pair(next,200)
  await verifyExample(example.id)
  proof.sameIdAfterRestart=true
  stage='detail'
  await page.click('#notif-list .notif-item[data-id="'+example.id+'"]')
  await page.waitForSelector('#detail-title',{visible:true})
  assert.ok(await page.$eval('#detail-title',(el,t)=>el.textContent===t,title))
  await disconnect()
  proof.cleared=true
  assert.equal(proof.pageErrors,0)
  proof.status='PASS_LOCAL'
} catch {
  // Pas de message d’exception, de requête, d’URL, de clé ou de code dans les preuves.
  proof.failureStage=stage
} finally {
  try { await browser?.close() } catch { proof.status='FAIL'; proof.browserCloseFailed=true }
  try { await pilot?.stop() } catch { proof.status='FAIL'; proof.stopFailed=true }
  if(dir) try {
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120})
    await assert.rejects(stat(dir),{code:'ENOENT'})
    proof.cleanup=true
  } catch { proof.status='FAIL'; proof.cleanupFailed=true }
  console.log(JSON.stringify(proof))
  if (proof.status!=='PASS_LOCAL') process.exitCode=1
}
