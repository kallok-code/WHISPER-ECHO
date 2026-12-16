// Banc Windows volontaire. Aucun accès aux conversations ou à une clé client.
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { startServer, createKey, request } from '../test/helpers.mjs'
import { syncPopup } from '../modules/popup-awen-echo/bridge.mjs'
const puppeteer=createRequire(import.meta.url)('puppeteer')
const root=fileURLToPath(new URL('../',import.meta.url))
if(process.env.WHISPER_QA_LOCAL_MODEL!=='1'||process.platform!=='win32') throw new Error('Windows et WHISPER_QA_LOCAL_MODEL=1 requis pour le tour local')
const models=await fetch('http://127.0.0.1:11434/api/tags',{redirect:'error',signal:AbortSignal.timeout(3000)}).then(r=>r.json())
assert.ok(models.models.some(m=>m.name==='llama3.2:latest'&&m.size>1000000000&&!m.remote_host))
const home=join(process.env.HERMES_HOME,'hermes-agent')
const py=join(home,'venv','Scripts','python.exe')
const temp=await mkdtemp(join(tmpdir(),'we-hermes-'))
const s=await startServer()
let browser,stage='connexion',runner
const log={}
try{
  const {token}=await createKey(s.base,{plan:'business',name:'DEV',scopes:['notify:read','notify:write','stream']})
  const other=await createKey(s.base,{plan:'business',name:'Autre'})
  browser=await puppeteer.launch({headless:true,executablePath:process.env.WHISPER_QA_BROWSER,
    args:['--disable-background-networking','--disable-sync','--no-first-run']})
  const p=await browser.newPage()
  p.setDefaultTimeout(9000)
  await p.goto(s.base)
  await p.click('#whisper-tab')
  await p.waitForSelector('#api-key',{visible:true})
  await p.type('#api-key',token)
  await p.click('#connect-btn')
  await p.waitForFunction(()=>document.querySelector('#live-dot').dataset.state==='on')
  await p.click('#panel-close')
  stage='Hermes'
  const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>
    ['systemroot','windir','comspec','path','pathext','temp','tmp','programfiles','processor_architecture','number_of_processors'].includes(key.toLowerCase()))),
    USERPROFILE:temp,HERMES_DISABLE_LAZY_INSTALLS:'1',HOME:temp,APPDATA:temp,LOCALAPPDATA:temp,HERMES_HOME:join(temp,'profil'),WE_AGENT_ROOT:home,
    WHISPER_HERMES_KEY:token,WHISPER_PORT:String(s.port),PYTHONUTF8:'1',NO_PROXY:'*',PYTHONDONTWRITEBYTECODE:'1'}
  runner=spawn(py,['-B',join(root,'scripts','qa-hermes-turn.py')],{env,cwd:temp,windowsHide:true,timeout:100000})
  let stdout=''
  runner.stdout.on('data',d=>{
    stdout+=d.toString()
    for(const l of d.toString().split(/\r?\n/))if(l.startsWith('WHISPER_QA ')){
      try{console.log('STEP '+JSON.stringify(JSON.parse(l.slice(11))))}catch{}
    }
  })
  runner.stderr.resume()
  const rc=await new Promise((resolve,reject)=>{runner.once('error',reject);runner.once('close',resolve)})
  log.hermes=stdout.split(/\r?\n/).filter(l=>l.startsWith('WHISPER_QA ')).map(l=>JSON.parse(l.slice(11)))
  log.exit=rc
  const items=(await request(s.base,'/v1/notifications',{token})).json.items.sort((a,b)=>a.data.seq-b.data.seq)
  log.phases=items.map(i=>i.data.phase)
  assert.equal(rc,0)
  const registration=log.hermes.find(row=>row.stage==="discovery")?.registered
  assert.ok(registration?.pre_llm_call>0&&registration?.on_session_end>0)
  const result=log.hermes.find(row=>row.stage==="result")
  assert.ok(result?.answer42===true&&result?.success===true&&result.iterations===1)
  assert.deepEqual(log.phases,['started','completed'])
  const id=items[0].data.task_id
  assert.match(id,/^[a-f0-9]{32}$/)
  assert.equal(items[1].data.task_id,id)
  for(const i of items)assert.deepEqual(Object.keys(i.data).sort(),['phase','seq','task_id'])
  assert.ok(!JSON.stringify(items).includes('17 plus 25'))
  assert.equal((await request(s.base,'/v1/notifications',{token:other.token})).json.items.length,0)
  log.isolated=true
  stage='SSE'
  await p.waitForFunction(()=>window.__whisper.state.notifications.length===2)
  assert.deepEqual((await p.evaluate(()=>window.__whisper.state.notifications.map(n=>n.id))).sort(),items.map(i=>i.id).sort())
  assert.ok(await p.$eval('#whisper-panel',e=>e.hidden))
  log.panelClosed=true
  await p.waitForSelector('#echo-beacon',{visible:true})
  await p.click('#echo-beacon')
  await p.waitForSelector('#notif-list .notif-item',{visible:true})
  await p.click('#notif-list .notif-item')
  await p.waitForSelector('#detail-view',{visible:true})
  assert.equal(await p.$eval('#detail-title',el=>el.textContent),items[1].title)
  assert.equal(await p.$eval('#detail-body',el=>el.textContent),items[1].body)
  log.web='completed'
  stage='native'
  await syncPopup({port:s.port,token,dir:temp,taskId:id})
  const file=join(temp,'WHISPER_HERMES.json')
  const popup=JSON.parse(await readFile(file,'utf8'))
  assert.equal(popup.phase,'completed')
  assert.equal(popup.status,'fresh')
  assert.equal(popup.pct,null)
  assert.ok(popup.etape.includes(id.slice(0,8)))
  const test=`from awen_lock_progress import Popup
import sys
p=Popup(sys.argv[1])
try:
 p.update()
 t=[p.c.itemcget(i,"text") for i in p.c.find_all() if p.c.type(i)=="text"]
 if not (p.winfo_viewable() and p.etat["message"] in t and p.etat["etape"].upper() in t): raise RuntimeError("popup")
finally:
 p.destroy()`
  execFileSync(py,['-B','-c',test,file],{cwd:join(root,'modules','popup-awen-echo'),timeout:8000,stdio:'pipe'})
  log.native='completed'
  console.log('NATIVE_OK '+JSON.stringify(log))
}catch(e){
  console.log('NATIVE_FAIL '+JSON.stringify({stage,log,error:e.name,where:String(e.stack).match(/qa-hermes\.mjs:\d+/)?.[0]}))
  process.exitCode=1
}finally{
  if(runner&&runner.exitCode===null&&!runner.killed)runner.kill()
  await browser?.close()
  await s.close()
  await rm(temp,{recursive:true,force:true,maxRetries:4})
}
