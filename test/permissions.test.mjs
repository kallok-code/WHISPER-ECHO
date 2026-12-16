import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN, createKey, request, startServer } from './helpers.mjs'

test('Droits applicatifs — séparer lecture, écriture, flux et actions du chat', async t=>{
  const s=await startServer()
  t.after(()=>s.close())
  const key=async scopes=>(await createKey(s.base,{scopes})).token
  const read=await key(['notify:read','chat'])
  const write=await key(['notify:write'])
  const stream=await key(['stream'])
  const call=(token,url,method='GET',body)=>request(s.base,'/v1/'+url,{method,token,body})
  assert.equal((await call(read,'notifications')).status,200)
  assert.equal((await call(read,'notifications','POST',{title:'Test'})).status,403)
  assert.equal((await call(read,'notifications/read-all','POST')).status,403)
  assert.equal((await call(read,'ingest/hermes','POST',{message:'Test'})).status,403)
  assert.equal((await call(read,'chat','POST',{message:'/list'})).status,200)
  assert.equal((await call(read,'chat','POST',{message:'/echo Test'})).status,403)
  assert.equal((await call(read,'stream/ticket','POST')).status,403)
  assert.equal((await call(stream,'stream/ticket','POST')).status,403)
  assert.equal((await call(write,'notifications','POST',{title:'Test'})).status,201)
  assert.equal((await call(write,'notifications')).status,403)
  assert.equal((await call(write,'stats')).status,403)
})

test('Révocation — fermer le flux actif de cette clé et invalider ses tickets en attente',async t=>{
  const s=await startServer()
  t.after(()=>s.close())
  const {key,token}=await createKey(s.base,{scopes:['stream','notify:read']})
  const ticket=async()=>(await request(s.base,'/v1/stream/ticket',{token,method:'POST'})).json.ticket
  const active=await ticket(), pending=await ticket()
  const res=await fetch(s.base+'/v1/stream?ticket='+encodeURIComponent(active),{signal:AbortSignal.timeout(4000)})
  assert.equal(res.status,200)
  const reader=res.body.getReader()
  assert.equal((await reader.read()).done,false)
  const r=await request(s.base,'/v1/admin/keys/'+key.id+'/revoke',{method:'POST',token:ADMIN})
  assert.equal(r.status,200)
  assert.equal((await reader.read()).done,true)
  assert.equal(s.core.consumeStreamTicket(pending),null)
})
