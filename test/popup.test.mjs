import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKey, request, startServer } from './helpers.mjs'
import { popupState, selectPopupState, syncPopup } from '../modules/popup-awen-echo/bridge.mjs'

test('Popup local — Hermes → API en mémoire → JSON UTF-8 sans identifiants ni métadonnées', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const dir = await mkdtemp(join(tmpdir(), 'whisper popup é-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { token } = await createKey(s.base)
  const sync = () => syncPopup({ port: s.port, token, dir })
  const state = async () => JSON.parse(await readFile(join(dir, 'WHISPER_HERMES.json'), 'utf8'))
  await sync()
  assert.equal((await state()).pct, null)
  const body = { title: 'Vérification', message: 'En cours', session_id: 'synthetic',
    data: { pct: 40, etapes_faites: 2, etapes_total: 5, extra: 'synthetic' } }
  const reply = await request(s.base, '/v1/ingest/hermes', { token, method: 'POST', body })
  assert.equal(reply.status, 201)
  const other = await request(s.base, '/v1/ingest/cline', { token, method: 'POST', body: { title: 'Exclu' } })
  assert.equal(other.status, 201)
  await sync()
  const data = await state()
  assert.equal(data.etape, body.title)
  assert.equal(data.message, body.message)
  assert.equal(data.pct, 40)
  assert.equal(data.etapes_faites, 2)
  assert.equal(data.etapes_total, 5)
  assert.equal(data.maj, reply.json.created_at)
  assert.ok(!JSON.stringify(data).includes('synthetic'))
  assert.deepEqual(await readdir(dir), ['WHISPER_HERMES.json'])
  if (process.env.WHISPER_TEST_POPUP_TK === '1') {
    const script = `
import sys
from types import SimpleNamespace
from awen_lock_progress import Popup, _pour_affichage
from datetime import datetime, timedelta
probe = SimpleNamespace(path=sys.argv[1], mtime=0)
if not Popup._lire(probe) or Popup._pourcentage(probe) != 40 or probe.etat["etapes_faites"] != 2:
    raise SystemExit("Contrat Python invalide")
when = datetime.fromisoformat(probe.etat["observed_at"])
def verify(state, seconds, expected):
    result = _pour_affichage(state, when + timedelta(seconds=seconds))
    if result["status"] != expected or result.get("pct") is not None or "xp_texte" in result:
        raise SystemExit("État visible incorrect")
verify(probe.etat, 120, "stale")
verify({**probe.etat, "watch": True}, 20, "stopped")
verify({**probe.etat, "status": "stopped"}, 1, "stopped")
verify({**probe.etat, "observed_at": "invalide"}, 1, "unknown")
verify({**probe.etat, "phase": "completed", "xp_texte": "XP"}, 1, "fresh")
legacy = {"message": "Test local", "pct": 40}
if _pour_affichage(legacy) != legacy:
    raise SystemExit("Ancien format modifié")
probe.etat = {"pct": None}
if Popup._pourcentage(probe) is not None:
    raise SystemExit("Pourcentage inattendu")
`
    execFileSync('python', ['-B', '-c', script, join(dir, 'WHISPER_HERMES.json')], {
      cwd: new URL('../modules/popup-awen-echo/', import.meta.url), timeout: 10000
    })
    t.diagnostic('Lecture Python du JSON en mode sans fenêtre réussie')
  }
  const { token: isolated } = await createKey(s.base, { name: 'isolé' })
  await syncPopup({ port: s.port, token: isolated, dir })
  assert.equal((await state()).pct, null)
  assert.notEqual((await state()).etape, body.title)
})

test('Popup — progression absente ou invalide, jamais calculée à partir des messages', () => {
  const event = { source: 'hermes', title: 'Préparation', level: 'success' }
  for (const pct of [undefined, null, -1, NaN, 101, '40', true]) {
    const data = popupState({ ...event, data: { pct, etapes_faites: 6, etapes_total: 2 } })
    assert.equal(data.pct, null)
    assert.ok(!data.etapes_total)
  }
  for (const pct of [0, 42.5, 100]) assert.equal(popupState({ ...event, data: { pct } }).pct, pct)
  assert.throws(() => popupState({ ...event, source: 'cline' }))
})

test('Popup — refuse les ports non numériques et les clés absentes avant toute écriture', async () => {
  await assert.rejects(syncPopup({ port: 'non-local', token: '', dir: '.' }), /port/i)
  await assert.rejects(syncPopup({ port: 8788, token: '', dir: '.' }), /WHISPER_POPUP_KEY/)
})

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const now = Date.parse('2026-12-15T10:00:00Z')
const native = (task_id, phase, age = 0) => ({
  source: 'hermes', title: 'synthetic', body: 'synthetic',
  created_at: new Date(now - age).toISOString(),
  data: { task_id, phase, seq: phase === 'started' ? 1 : 2, pct: 99, xp: 123, xp_texte: 'synthetic' }
})

test('Popup — deux tâches, démarrage tardif, résultats isolés, aucun texte libre ni XP', () => {
  const events = [native(A, 'started'), native(B, 'started', 1000), native(A, 'completed', 2000)]
  const all = selectPopupState(events, { now })
  assert.equal(all.phase, 'started')
  assert.equal(all.maj, events[1].created_at)
  for (const phase of ['completed', 'cancelled', 'failed', 'unknown']) {
    events[2] = native(A, phase, 2000)
    const state = selectPopupState(events, { now, taskId: A })
    assert.equal(state.status, 'fresh')
    assert.equal(state.phase, phase)
    assert.equal(state.seq, 2)
    assert.equal(state.pct, null)
    assert.equal(state.maj, events[2].created_at)
    assert.doesNotMatch(JSON.stringify(state), /synthetic|xp|a{32}/i)
  }
  assert.equal(selectPopupState([events[1]], { now, taskId: A }).status, 'unknown')
  assert.throws(() => selectPopupState(events, { now, taskId: 'invalid' }))
})

test('Popup — un événement ancien ne redevient pas actuel lors de la relecture', () => {
  const completed = native(A, 'completed', 120000)
  const state = selectPopupState([native(A, 'started'), completed], { now, taskId: A })
  assert.equal(state.status, 'stale')
  assert.equal(state.maj, completed.created_at)
  assert.equal(state.phase, undefined)
  assert.equal(state.pct, null)
  assert.equal(selectPopupState([native(A, 'started', 119999)], { now }).status, 'fresh')
  assert.equal(selectPopupState([native(A, 'started', -60000)], { now }).status, 'unknown')
  assert.equal(selectPopupState([{ ...completed, created_at: 'bad' }], { now }).status, 'unknown')
  assert.equal(selectPopupState([], { now }).status, 'unknown')
  const conflict = [native(A, 'cancelled'), native(A, 'completed')]
  assert.equal(selectPopupState(conflict, { now }).status, 'unknown')
  const bad = { ...completed, data: { task_id: A, phase: 'completed', seq: 1 } }
  assert.equal(selectPopupState([bad], { now }).status, 'unknown')
})

test('Popup — filtre réel API par tâche, dernier arrêt non masqué, révocation sans résultat périmé', async t => {
  const s = await startServer()
  t.after(() => s.close())
  const dir = await mkdtemp(join(tmpdir(), 'popup-rc2-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { token, key } = await createKey(s.base)
  const sync = taskId => syncPopup({ port: s.port, token, dir, taskId })
  const state = async () => JSON.parse(await readFile(join(dir, 'WHISPER_HERMES.json'), 'utf8'))
  for (const { data } of [native(A, 'cancelled'), native(B, 'completed'), native(A, 'started')]) {
    const body = { title: 'synthetic', message: 'synthetic', data }
    const result = await request(s.base, '/v1/ingest/hermes', { method: 'POST', body, token })
    assert.equal(result.status, 201)
  }
  await sync(A)
  assert.equal((await state()).phase, 'cancelled')
  await sync(B)
  assert.equal((await state()).phase, 'completed')
  await sync('c'.repeat(32))
  assert.equal((await state()).status, 'unknown')
  await sync()
  assert.equal((await state()).phase, 'completed')
  s.core.revokeKey(key.id)
  await assert.rejects(sync(A), /HTTP 401/)
  assert.equal((await state()).status, 'unknown')
  assert.equal((await state()).phase, undefined)
})
