import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createAdminAudit } from '../src/admin-audit.mjs'
import { openStore } from '../src/store.mjs'

const keyId = 'key_' + 'd'.repeat(32)
const at = '2026-12-15T14:38:19.000Z'
const creation = { action: 'create', keyId, at, before: null, after: 'free' }

function setup(t) {
  const store = openStore()
  t.after(() => store.close())
  const record = createAdminAudit(store)
  const rows = () => store.all('SELECT * FROM admin_audit ORDER BY id').map(row => ({ ...row }))
  return { store, record, rows }
}

test('Journal admin — colonnes minimales, ordre stable et requêtes corrélées', t => {
  const {store, record, rows} = setup(t)
  const requestId = randomUUID()
  store.tx(() => record({...creation, requestId, token:'interdit', name:'exclu', secret:'omis'}))
  const next = createAdminAudit(store)
  store.tx(() => next({...creation, action:'plan', before:'free', after:'business'}))
  store.tx(() => next({...creation, action:'revoke', before:'active', after:'revoked'}))
  const entries = rows()
  assert.deepEqual(entries[0], {id:1, action:'create', key_id:keyId, request_id:requestId,
    before_value:null, after_value:'free', created_at:at})
  assert.deepEqual(entries.map(r => [r.id, r.action, r.before_value, r.after_value]),
    [[1,'create',null,'free'], [2,'plan','free','business'], [3,'revoke','active','revoked']])
  assert.equal(new Set(entries.map(r => r.request_id)).size, 3)
  for (const entry of entries) assert.match(entry.request_id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)
  assert.doesNotMatch(JSON.stringify(entries), /interdit|exclu|omis/)
})

test('Journal admin — une entrée invalide ne laisse ni opération ni valeur sensible', t => {
  const {store, record, rows} = setup(t)
  const forbidden = 'aucun-texte-libre'
  const mutations = [
    {action:forbidden}, {keyId:forbidden}, {requestId:forbidden}, {before:forbidden},
    {after:forbidden}, {at:forbidden}, {at:'2026-02-30T09:00:00Z'},
    {keyId:[keyId]}, {requestId:[randomUUID()]}, {after:{plan:'free'}}
  ]
  for (const mutation of mutations) {
    assert.throws(() => store.tx(() => {
      store.run('INSERT INTO usage VALUES (?,?,?)', [keyId, '2026-12', 1])
      record({...creation,...mutation})
    }), error => error instanceof TypeError && !error.message.includes(forbidden))
    assert.equal(store.get('SELECT COUNT(*) AS n FROM usage').n, 0)
  }
  assert.deepEqual(rows(), [])
})

test('Journal admin — la transaction annule aussi bien le changement que son reçu', t => {
  const {store, record, rows} = setup(t)
  const requestId = randomUUID()
  store.tx(() => {
    store.run('INSERT INTO api_keys(id,name,prefix,hash,plan,scopes,created_at) VALUES(?,?,?,?,?,?,?)',
      [keyId, 'test', 'fixture', 'fixture', 'free', '[]', at])
    record({...creation, requestId})
  })
  const change = {...creation, action:'plan', before:'free', after:'pro'}
  const update = () => store.run("UPDATE api_keys SET plan='pro' WHERE id=?", [keyId])
  assert.throws(() => store.tx(() => {
    update()
    record(change)
    throw new Error('échec après le reçu')
  }), /échec après le reçu/)
  assert.throws(() => store.tx(() => {
    update()
    record({...change, requestId})
  }), /append-only|UNIQUE/)
  assert.equal(store.get('SELECT plan FROM api_keys WHERE id=?', [keyId]).plan, 'free')
  assert.equal(rows().length, 1)
})

test('Journal admin — refus de mutation directe et remplacement, autres tables intactes', t => {
  const {store, record, rows} = setup(t)
  store.tx(() => record(creation))
  const original = rows()
  for (const statement of [
    "UPDATE admin_audit SET after_value = 'pro' WHERE id = 1",
    'DELETE FROM admin_audit',
    'INSERT OR REPLACE INTO admin_audit SELECT * FROM admin_audit',
    'REPLACE INTO admin_audit(action,key_id,request_id,before_value,after_value,created_at) ' +
      'SELECT action,key_id,request_id,before_value,after_value,created_at FROM admin_audit'
  ]) assert.throws(() => store.run(statement), /append-only/)
  assert.deepEqual(rows(), original)
  store.run('INSERT INTO usage VALUES (?,?,?)', [keyId, '2026-12', 1])
  assert.equal(store.run('UPDATE usage SET count=count+1').changes, 1)
  assert.equal(store.run('DELETE FROM usage').changes, 1)
  assert.equal(store.get('PRAGMA integrity_check').integrity_check, 'ok')
})
