import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN, request, startServer, createKey } from './helpers.mjs'
import { createCore } from '../src/core.mjs'

test('Rotation — retirer flux et tickets dès la rotation, refuser tout nouveau flux pendant la grâce', async t=>{
  const s=await startServer()
  t.after(()=>s.close())
  const {key,token}=await createKey(s.base,{name:'Pilote'})
  const post=(path,token,body)=>request(s.base,path,{method:'POST',token,body})
  const ticket=async token=>post('/v1/stream/ticket',token)
  const live=(await ticket(token)).json.ticket, pending=(await ticket(token)).json.ticket
  const response=await fetch(s.base+'/v1/stream?ticket='+live,{signal:AbortSignal.timeout(6000)})
  assert.equal(response.status,200)
  const reader=response.body.getReader()
  assert.equal((await reader.read()).done,false)
  const rotated=await post('/v1/admin/keys/'+key.id+'/rotate',ADMIN,{grace_seconds:120})
  assert.equal(rotated.status,200)
  assert.equal((await reader.read()).done,true)
  assert.equal(s.core.consumeStreamTicket(pending),null)
  assert.equal((await request(s.base,'/v1/me',{token})).status,200)
  const blocked=await ticket(token)
  assert.equal(blocked.status,403)
  assert.equal(blocked.json.error.code,'key_rotated')
  assert.equal((await ticket(rotated.json.token)).status,201)
  const audit=s.core.store.get("SELECT request_id FROM admin_audit WHERE action='rotate'")
  assert.equal(audit.request_id,rotated.headers.get('x-request-id'))
})

test('Rotation — identités déjà résolues inutilisables après expiration de la grâce',t=>{
  let now=Date.now()
  const core=createCore({now:()=>new Date(now)})
  t.after(()=>core.close())
  const {key,token}=core.createKey({name:'Ancien'})
  const initial=core.resolveIdentity(token).identity
  const next=core.rotateKey(key.id,2)
  const during=core.resolveIdentity(token).identity
  const notification=core.createNotification(during,{title:'En transition'}).notification
  now+=2000
  for(const identity of [initial,during]) {
    assert.throws(()=>core.listNotifications(identity),{status:401})
    assert.throws(()=>core.createNotification(identity,{title:'Trop tard'}),{status:401})
    assert.throws(()=>core.issueStreamTicket(identity),{status:401})
  }
  const fresh=core.resolveIdentity(next.token).identity
  assert.equal(core.getNotification(fresh,notification.id).title,'En transition')
  assert.equal(core.usageFor(fresh).used,1)
})
