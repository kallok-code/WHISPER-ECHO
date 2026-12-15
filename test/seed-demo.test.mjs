import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCore } from '../src/core.mjs'

test('Seed — deux bases temporaires isolées, sans clé admin ni secret sur stdout', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'whisper-seed-test-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('../scripts/seed_demo.mjs', import.meta.url))
  const dirs = new Set()
  for (let i = 0; i < 2; i++) {
    const output = execFileSync(process.execPath, [script], {
      cwd: tmp, encoding: 'utf8', timeout: 10000,
      env: { TMPDIR: tmp, TMP: tmp, TEMP: tmp, WHISPER_ADMIN_KEY: 'synthetic',
        WHISPER_DB: join(tmp, 'real.db'), WHISPER_DATA_DIR: join(tmp, 'real') }
    })
    assert.doesNotMatch(output, /wsk_|wadm_|synthetic/)
    const { data_dir: dir, keys_file: file, db } = JSON.parse(output)
    assert.equal(dirname(resolve(dir)), resolve(tmp))
    assert.equal(file, join(dir, 'demo-keys.json'))
    assert.equal(db, join(dir, 'whisper.db'))
    dirs.add(dir)
    assert.deepEqual((await readdir(dir)).sort(), ['demo-keys.json', 'whisper.db'])
    if (process.platform !== 'win32') {
      assert.equal((await stat(dir)).mode & 0o077, 0)
      assert.equal((await stat(file)).mode & 0o077, 0)
    }
    const tokens = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(Object.keys(tokens).sort(), ['cline', 'gps', 'hermes'])
    const core = createCore({ dbPath: db, adminKey: null, webhookTargets: [] })
    try {
      for (const [source, token] of Object.entries(tokens)) {
        const { identity } = core.resolveIdentity(token)
        assert.equal(identity.isAdmin, false)
        const { items } = core.listNotifications(identity, {})
        assert.deepEqual(items.map(n => n.source), [source])
      }
    } finally { core.close() }
  }
  assert.equal(dirs.size, 2)
  assert.equal((await readdir(tmp)).length, 2)
})
