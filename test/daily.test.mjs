import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { openPilot } from '../src/pilot.mjs'
import { dailyLocation, connectDaily } from '../src/daily.mjs'
import { request } from './helpers.mjs'

function fixture(t, release=()=>{}) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'echo-daily-')))
  const root=join(dir,'WhisperEcho','Hermes-v1')
  mkdirSync(root,{recursive:true})
  const profile=join(dir,'profil')
  const receipt=join(root,'owner.json')
  writeFileSync(receipt,JSON.stringify({version:1,profile}))
  const file=join(root,'daily.sqlite')
  const db=new DatabaseSync(file)
  db.exec('CREATE TABLE whisper_events(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT,uid TEXT,phase TEXT,seq INTEGER,expires INTEGER,lease_until INTEGER DEFAULT 0, UNIQUE(scope,uid,seq))')
  t.after(async()=>{try {await release()} finally {db.close();rmSync(dir,{recursive:true,force:true,maxRetries:4})}})
  function put(phase='started',seq=1,uid='a'.repeat(32),expires=Math.floor(Date.now()/1000)+100,scope='daily-v1'){
    db.prepare('INSERT INTO whisper_events(scope,uid,phase,seq,expires) VALUES (?,?,?,?,?)').run(scope,uid,phase,seq,expires)
  }
  return {put,dir,profile,receipt,file,db,count:()=>db.prepare('SELECT count(*) n FROM whisper_events').get().n}
}

async function box(p) {
  const base=new URL(p.url).origin
  const {json:{token}}=await request(base,'/v1/pilot/pair',{method:'POST',headers:{origin:base},body:{code:p.renew()}})
  return (await request(base,'/v1/notifications',{headers:{authorization:'Bearer '+token}})).json.items
}

test('Hermes quotidien • reprise hors ligne et après rotation sans clé entre les processus',async t=>{
  let p
  const {put,dir,profile,count}=fixture(t,()=>p?.stop())
  put()
  assert.equal(dailyLocation(join(dir,'autre'),dir),undefined)
  const options={daily:dailyLocation(profile,dir)}
  p=await openPilot(profile,options)
  assert.equal((await box(p))[0].data.phase,'started')
  await box(p)
  put('completed',2)
  p.daily.poll()
  assert.deepEqual((await box(p)).map(x=>x.data.phase),['completed','started'])
  assert.equal(count(),0)
  await p.stop()
  put('completed',2) // COMMIT de la boîte réussi, mais acquittement local perdu.
  p=await openPilot(profile,options)
  assert.equal(p.daily.stats.replayed,1)
  assert.equal((await box(p)).length,2)
  assert.equal(count(),0)
})
test('Hermes quotidien • champs non autorisés et expiration ne passent pas dans la boîte',t=>{
  let d
  const {put,file,count}=fixture(t,()=>d?.close())
  put('contenu libre',1,'b'.repeat(32))
  put('started',1,'nom personnel')
  put('failed',1,'d'.repeat(32))
  put('started',1,'e'.repeat(32),1)
  put('started',1,'f'.repeat(32),2,'autre')
  put('failed',2)
  const calls=[]
  d=connectDaily({file},event=>{calls.push(event);return {status:201}})
  assert.equal(d.stats.rejected,3)
  assert.equal(d.stats.expired,1)
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].data,{task_id:'a'.repeat(32),phase:'failed',seq:2})
  assert.equal(count(),1)
})
test('Hermes quotidien • pas d’acquittement sur échec ou code inattendu, retrait immédiat',t=>{
  const {put,file,count,receipt,dir,profile}=fixture(t)
  put()
  let calls=0
  const daily=connectDaily(dailyLocation(profile,dir),()=>{
    if (++calls===1) throw new Error('indisponible')
    return {status:calls===2?402:201}
  })
  t.after(()=>daily.close())
  daily.poll()
  assert.equal(count(),1)
  daily.poll()
  assert.equal(count(),0)
  put('cancelled',2)
  rmSync(receipt)
  daily.poll()
  assert.equal(count(),1)
  assert.equal(calls,3)
  assert.ok(file.endsWith('daily.sqlite'))
})
test('Hermes quotidien • une autre base ou un autre compartiment est préservé',t=>{
  const {db,file,put,count}=fixture(t)
  put()
  db.exec('CREATE TABLE autre(val)')
  assert.throws(()=>connectDaily({file},()=>({status:201})),/dédiée/)
  assert.equal(count(),1)
})
