#!/usr/bin/env node
// Le contrôleur peut interrompre le travailleur si sa boucle se bloque.
// Tout le trafic passe directement sur le port temporaire de ce seul serveur.
import assert from 'node:assert/strict'
import { Agent, request } from 'node:http'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { VERSION, createCore } from '../src/core.mjs'
import { createWhisperServer } from '../src/server.mjs'

const smoke = process.argv.includes('--smoke')
const limits = workerData?.limits ?? {
  protocol:'whisper.endurance.v1', mode:smoke ? 'smoke' : 'endurance',
  durationMs:smoke ? 5000 : 90000, hardStopMs:smoke ? 15000 : 100000,
  callsTimeoutMs:3000, intervalMs:250, cycles:smoke ? 20 : 360,
  plan:'premium', connectionsSse:1, requestsPerCycle:3, maxErrors:0,
  maxScheduleLagMs:500, maxHttpMs:{p95:100,p99:250}, maxSseMs:{p95:150,p99:500},
  maxSampledRssMiB:256, maxCpuPercentOneCore:80
}
const round = x => Number(x.toFixed(3))
function distribution(values) {
  const sorted = [...values].sort((a,b)=>a-b)
  const result = { samples:sorted.length }
  for (const p of [50,95,99,100]) result['p'+p] = sorted[Math.ceil(p*sorted.length/100)-1]
  return result
}

async function exercise(dir) {
  let stage='setup', core, app, port, token, stream
  const deadline = AbortSignal.timeout(limits.hardStopMs-2000)
  const agent = new Agent({keepAlive:true,maxSockets:3})
  const report = {status:'FAIL',completed:0,requests:0,errors:0}
  const series = {create:[],replay:[],read:[],sse:[]}
  const expected = new Map(), seen = new Set()
  const send = (path, method, body, idem, live=false) => {
    const headers = {}
    if (!live) headers.authorization = 'Bearer '+token
    if (body) headers['content-type']='application/json'
    if (idem) headers['idempotency-key']=idem
    const signal = live ? deadline : AbortSignal.any([deadline,AbortSignal.timeout(limits.callsTimeoutMs)])
    report.requests++
    return new Promise((resolve,reject)=>{
      const req = request({hostname:'127.0.0.1',port,agent,path,method,headers,signal},resolve)
      req.once('error',reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  }
  async function call(path, status=200, method='GET', body, idem, operation) {
    const begin = performance.now()
    const res = await send(path,method,body,idem)
    let raw=''
    res.setEncoding('utf8')
    for await (const chunk of res) raw+=chunk
    assert.equal(res.statusCode,status)
    if (operation==='replay') assert.equal(res.headers['idempotent-replayed'],'true')
    const data=JSON.parse(raw)
    if (operation) series[operation].push(performance.now()-begin)
    return data
  }
  const events=[]
  let disconnected=false, streamError=false
  async function consume() {
    let buffer='',ready=false
    stream.setEncoding('utf8')
    for await (const chunk of stream) {
      buffer+=chunk
      const frames=buffer.split('\n\n')
      buffer=frames.pop()
      for (const frame of frames) {
        if (frame.startsWith(':')) continue
        const type=/^event: (.+)$/m.exec(frame)?.[1]
        if (!ready) { assert.equal(type,'ready'); ready=true; continue }
        assert.equal(type,'notification')
        const id=/^id: (.+)$/m.exec(frame)?.[1]
        const data=JSON.parse(/^data: (.+)$/m.exec(frame)?.[1])
        assert.ok(id && data.id===id && !seen.has(id))
        seen.add(id)
        events.push({id,at:performance.now()})
      }
    }
    assert.ok(ready && !buffer)
    disconnected=true
  }

  try {
    core=createCore({dbPath:join(dir,'trial.sqlite'),webhookTargets:[],quiet:true})
    app=createWhisperServer(core,{quiet:true,corsOrigins:[],telegramSecret:'',telegramKey:''})
    const address=await app.listen(0,'127.0.0.1')
    assert.equal(address.address,'127.0.0.1')
    port=address.port
    const owner=core.createKey({name:'synthetic',plan:limits.plan,scopes:['notify:read','notify:write','stream']})
    token=owner.token
    stage='stream-open'
    const {ticket}=await call('/v1/stream/ticket',201,'POST')
    stream=await send('/v1/stream?ticket='+encodeURIComponent(ticket),'GET',null,null,true)
    assert.equal(stream.statusCode,200)
    const ended=consume().catch(()=>{streamError=true})
    const rss=()=>process.memoryUsage.rss()/1048576
    const initial=rss()
    let peak=initial,lag=0
    const cpu=process.cpuUsage()
    const begin=performance.now()
    const waitUntil=async at=>{
      while (performance.now()<at) await sleep(Math.max(1,at-performance.now()),null,{signal:deadline})
    }
    for (let n=0;n<limits.cycles;n++) {
      stage='schedule'
      const at=begin+n*limits.intervalMs
      await waitUntil(at)
      assert.ok(!disconnected && !streamError)
      const start=performance.now()
      lag=Math.max(lag,start-at)
      assert.ok(lag<=limits.maxScheduleLagMs && start<begin+limits.durationMs)
      const idem='local:trial:'+n
      const body={source:'api',title:'Essai '+n}
      const path='/v1/notifications'
      stage='create'
      const item=await call(path,201,'POST',body,idem,'create')
      assert.ok(item.id && item.title===body.title && !expected.has(item.id))
      expected.set(item.id,start)
      stage='replay'
      assert.equal((await call(path,200,'POST',body,idem,'replay')).id,item.id)
      stage='read'
      const read=await call(path+'/'+encodeURIComponent(item.id),200,'GET',null,null,'read')
      assert.ok(read.id===item.id && read.title===body.title && read.source===body.source)
      peak=Math.max(peak,rss())
      report.completed++
    }
    await waitUntil(begin+limits.durationMs)
    const elapsed=performance.now()-begin
    const used=process.cpuUsage(cpu)
    const pct=(used.user+used.system)/(10*elapsed)
    const final=rss()
    peak=Math.max(peak,final)
    report.loadMs=round(elapsed)
    report.creationsPerSecond=round(report.completed*1000/elapsed)
    report.maxScheduleLagMs=round(lag)
    report.rssMiB={initial:round(initial),sampledMax:round(peak),final:round(final)}
    report.cpu={userMs:round(used.user/1000),systemMs:round(used.system/1000),percentOneCore:round(pct)}
    stage='accounting'
    report.usage=(await call('/v1/usage')).used
    report.stored=(await call('/v1/stats')).total
    assert.equal(report.usage,limits.cycles)
    assert.equal(report.stored,limits.cycles)
    stage='stream-close'
    assert.ok(!disconnected && !streamError)
    core.revokeKey(owner.key.id)
    await ended
    assert.ok(disconnected && !streamError)
    assert.deepEqual(events.map(e=>e.id),[...expected.keys()])
    series.sse=events.map(e=>e.at-expected.get(e.id))
    assert.ok(series.sse.every(ms=>ms>=0))
    report.orderedUniqueSse=true
    report.latencyMs=Object.fromEntries(Object.entries(series).map(([k,v])=>[k,distribution(v)]))
    stage='thresholds'
    report.failedLimits=[]
    for(const [name,values] of Object.entries(report.latencyMs)){
      const bound=name==='sse'?limits.maxSseMs:limits.maxHttpMs
      for(const k of ['p95','p99']) if(values[k]>bound[k]) report.failedLimits.push(name+'.'+k)
      for(const k of ['p50','p95','p99','p100']) values[k]=round(values[k])
    }
    if(peak>limits.maxSampledRssMiB) report.failedLimits.push('rss')
    if(pct>limits.maxCpuPercentOneCore) report.failedLimits.push('cpu')
    assert.equal(report.failedLimits.length,0)
    report.status=limits.mode==='smoke'?'PASS_SMOKE':'PASS_LOCAL'
  } catch {
    report.failureStage=stage
    report.errors++
  } finally {
    stream?.destroy()
    agent.destroy()
    try { await app?.close() } finally { core?.close() }
  }
  return report
}

async function supervise() {
  const started=performance.now()
  let dir,worker,timer,forced
  let result={status:'FAIL',failureStage:'setup'}
  const stop=reason=>{
    forced=reason
    void worker?.terminate()
  }
  const interrupt=()=>stop('interrupted')
  process.once('SIGINT',interrupt)
  process.once('SIGTERM',interrupt)
  try {
    dir=await mkdtemp(join(tmpdir(),'whisper-endurance-'))
    worker=new Worker(new URL(import.meta.url),{workerData:{dir,limits}})
    timer=setTimeout(()=>stop('hard-stop'),Math.max(1,limits.hardStopMs-performance.now()+started))
    await new Promise(resolve=>{
      worker.once('message',msg=>{result=msg})
      worker.once('error',()=>{forced='worker'})
      worker.once('exit',code=>{if(code && !forced) forced='exit'; resolve()})
    })
  } catch { forced='setup' }
  finally {
    clearTimeout(timer)
    if (forced) result={status:'FAIL',failureStage:forced}
    result.cleanup=false
    if(dir) try {
      await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100})
      await assert.rejects(stat(dir),{code:'ENOENT'})
      result.cleanup=true
    } catch { result.status='FAIL'; result.failureStage='cleanup' }
    console.log(JSON.stringify({type:'result',mode:limits.mode,version:VERSION,platform:process.platform,
      node:process.version,...result,totalMs:round(performance.now()-started)}))
    if (result.status==='FAIL') process.exitCode=1
  }
}

if(isMainThread) {
  if(process.argv.slice(2).some(x=>!['--smoke','--targets'].includes(x))) {
    console.log(JSON.stringify({status:'FAIL',failureStage:'arguments'}))
    process.exitCode=1
  } else {
    console.log(JSON.stringify({type:'targets',...limits}))
    if(!process.argv.includes('--targets')) await supervise()
  }
} else {
  try { parentPort.postMessage(await exercise(workerData.dir)) }
  catch { parentPort.postMessage({status:'FAIL',failureStage:'shutdown'}) }
}
