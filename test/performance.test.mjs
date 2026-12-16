import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCore} from '../src/core.mjs'

test('La dernière activité est arrondie à la minute sans mettre en cache la clé ni ses droits', t => {
  let ms = Date.UTC(2026, 0, 1)
  const core = createCore({now: () => new Date(ms)})
  t.after(()=>core.close())
  const {key,token} = core.createKey({name:'lecture'})
  const used = () => core.listKeys().find(k=>k.id===key.id).last_used_at
  assert.equal(used(),null)
  assert.equal(core.resolveIdentity(token).identity.id,key.id)
  const first=used()
  assert.equal(first,new Date(ms).toISOString())
  ms+=59999
  assert.ok(core.resolveIdentity(token).identity)
  assert.equal(used(),first)
  ms++
  assert.ok(core.resolveIdentity(token).identity)
  assert.equal(used(),new Date(ms).toISOString())
  ms-=2000
  assert.ok(core.resolveIdentity(token).identity)
  assert.equal(used(),new Date(ms).toISOString())
  core.revokeKey(key.id)
  assert.equal(core.resolveIdentity(token).error,'key_revoked')
})
