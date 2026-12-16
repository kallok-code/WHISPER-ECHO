import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../src/store.mjs'

// Compter les compilations évite d'imposer un seuil de temps dépendant du poste.
function fixture(t) {
  const store = openStore()
  t.after(() => store.close())
  const calls = new Map()
  const prepare = store.raw.prepare.bind(store.raw)
  store.raw.prepare = sql => {
    calls.set(sql, (calls.get(sql) ?? 0) + 1)
    return prepare(sql)
  }
  return { store, count: sql => calls.get(sql) ?? 0 }
}

test('SQLite — préparation partagée, résultats à jour et paramètres isolés', t => {
  const { store, count } = fixture(t)
  const update = 'INSERT INTO usage VALUES (?,?,1) ON CONFLICT(key_id,period) DO UPDATE SET count=count+1'
  const read = 'SELECT count FROM usage WHERE key_id=? AND period=?'
  const pair = ['local', '2026-12']
  for (let i = 1; i <= 100; i++) {
    assert.equal(store.run(update, pair).changes, 1)
    assert.equal(store.get(read, pair).count, i)
    assert.equal(store.all(read, ['ailleurs', pair[1]]).length, 0)
  }
  assert.equal(count(update), 1)
  assert.equal(count(read), 1)
  const named = 'SELECT $a AS a, $b AS b'
  assert.equal(store.get(named, [{a: 1, b: 2}]).b, 2)
  assert.equal(store.get(named, [{a: 3}]).b, null)
  assert.equal(store.get(read, [pair[0]]), undefined)
  const other = openStore()
  try { assert.equal(other.get(read, pair), undefined) } finally { other.close() }
})

test('SQLite — 128 textes SQL exacts au plus, éviction du moins récemment utilisé', t => {
  const { store, count } = fixture(t)
  const sql = i => 'SELECT ? AS n, ' + i + ' AS index_sql'
  for (let i = 0; i < 128; i++) assert.equal(store.get(sql(i), [0]).index_sql, i)
  assert.equal(store.get(sql(0), [9]).n, 9)
  store.get(sql(128), [1])
  store.get(sql(0), [2])
  store.get(sql(1), [3])
  assert.equal(count(sql(0)), 1)
  assert.equal(count(sql(1)), 2)
  const long = 'SELECT 1 AS n /*' + 'x'.repeat(4096) + '*/'
  for (let i = 0; i < 2; i++) assert.equal(store.get(long).n, 1)
  assert.equal(count(long), 2)
})

test('SQLite — une fonction SQL réentrante dispose de son propre curseur', t => {
  const { store, count } = fixture(t)
  const sql = 'SELECT descend(?) AS n'
  store.raw.function('descend', n => n ? 1 + store.get(sql, [n - 1]).n : 0)
  assert.equal(store.get(sql, [0]).n, 0)
  assert.equal(store.get(sql, [3]).n, 3)
  assert.equal(store.get(sql, [0]).n, 0)
  assert.equal(count(sql), 4)
})

test('SQLite — erreur propagée une fois, rollback et reprise après changement de schéma', t => {
  const { store, count } = fixture(t)
  const insert = 'INSERT INTO usage VALUES (?, ?, ?)'
  const params = ['local', '2026-12', 1]
  let writes = 0
  store.raw.function('record_write', () => ++writes)
  store.raw.exec('CREATE TEMP TRIGGER probe BEFORE INSERT ON usage BEGIN SELECT record_write(); END')
  assert.throws(() => store.tx(() => {
    store.run(insert, params)
    store.run(insert, params)
  }), /UNIQUE/)
  assert.equal(writes, 2)
  assert.equal(store.get('SELECT COUNT(*) n FROM usage').n, 0)
  assert.equal(store.tx(() => store.run(insert, params).changes), 1)
  const query = 'SELECT * FROM sample'
  store.raw.exec('CREATE TABLE sample (a); INSERT INTO sample VALUES (1)')
  assert.equal(store.get(query).a, 1)
  store.raw.exec('ALTER TABLE sample ADD COLUMN b DEFAULT 2')
  assert.equal(store.get(query).b, 2)
  store.raw.exec('DROP TABLE sample')
  assert.throws(() => store.get(query), /no such table/)
  assert.equal(count(query), 1)
  store.raw.exec('CREATE TABLE sample (c); INSERT INTO sample VALUES (3)')
  assert.deepEqual({ ...store.get(query) }, { c: 3 })
  assert.equal(count(query), 2)
})
