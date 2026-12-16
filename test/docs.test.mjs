import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN, request, startServer } from './helpers.mjs'

async function docs(t) {
  const s = await startServer()
  t.after(() => s.close())
  const page = await request(s.base, '/docs')
  assert.equal(page.status, 200)
  return { base: s.base, page, html: page.text }
}

test('Guide HTTP · styles de même origine, défilement dédié et liens locaux', async t => {
  const { base, page, html } = await docs(t)
  const alias = await request(base, '/docs.html')
  assert.equal(alias.status, 200)
  assert.equal(alias.text, html)
  const csp = page.headers.get('content-security-policy')
  assert.equal(alias.headers.get('content-security-policy'), csp)
  assert.match(csp, /(?:^|;\s*)style-src 'self'(?:;|$)/)
  assert.ok(!/<(?:style|script)\b|\sstyle\s*=/i.test(html))
  assert.ok(html.includes('<body class="docs-page">'))
  assert.ok(html.includes('<link rel="stylesheet" href="/whisper.css">'))
  const css = await request(base, '/whisper.css')
  assert.equal(css.status, 200)
  assert.match(css.headers.get('content-type'), /^text\/css/)
  assert.ok(/body\.docs-page\s*\{[^}]*overflow:\s*auto\b/.test(css.text))
  assert.ok(/\.doc pre\s*\{[^}]*white-space:\s*pre-wrap\b/.test(css.text))
  assert.ok(/<html lang="fr-CA">/.test(html))
  assert.ok(/<meta charset="utf-8">/.test(html))
  assert.ok(/<meta name="viewport" content="width=device-width[^"]*initial-scale=1/.test(html))
  assert.ok(/<title>[^<]*WHISPER-ECHO[^<]*<\/title>/.test(html))
  assert.ok(/<meta name="description" content="[^"]+">/.test(html))
  const manifest = await request(base, '/manifest.webmanifest')
  assert.ok(html.includes('name="theme-color" content="' + manifest.json.theme_color + '"'))
  for (const [, link] of html.matchAll(/\bhref="([^"]+)"/g)) {
    if (link.startsWith('#')) assert.ok(html.includes('id="' + link.slice(1) + '"'), link)
    else {
      assert.match(link, /^\/(?!\/)/)
      assert.equal((await request(base, link)).status, 200, link)
    }
  }
})

test('Guide HTTP · les routes du serveur standard concordent avec OpenAPI', async t => {
  const { base, html } = await docs(t)
  const { json: spec } = await request(base, '/openapi.json')
  const entries = [...html.matchAll(/<dt>(.+?)<\/dt>/g)]
  const documented = entries.flatMap(([, line]) => {
    const methods = line.split('<code>')[0].match(/\b(?:GET|POST|PATCH|DELETE)\b/g)
    return [...line.matchAll(/<code>(\/[^<]+)<\/code>/g)]
      .flatMap(([, path]) => methods.map(method => method + ' ' + path))
  })
  const actual = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.keys(item).filter(k => ['get', 'post', 'patch', 'delete'].includes(k))
      .map(k => k.toUpperCase() + ' ' + path))
  assert.deepEqual(documented.sort(), actual.sort())
})

// Le test rejoue les corps JSON publiés sur une API en mémoire, sans exécuter le shell.
test('Guide HTTP · démarrage séparé, émission, création, relecture et révocation', async t => {
  const { base, html } = await docs(t)
  const first = html.indexOf('Terminal 1')
  const command = html.indexOf('<code>node src/cli.mjs</code>')
  const second = html.indexOf('Terminal 2')
  const adminKey = html.indexOf('Get-Content -Raw ./data/admin.key')
  assert.ok(first >= 0 && first < command && command < second && second < adminKey)
  assert.ok(!html.includes('WHISPER_ADMIN_KEY='))
  const body = name => JSON.parse(html.match(new RegExp('\\$' + name + " = '([^']+)'"))[1])
  const issued = await request(base, '/v1/admin/keys', { token: ADMIN, method: 'POST', body: body('spec') })
  assert.equal(issued.status, 201)
  const { token, key } = issued.json
  assert.deepEqual(key.scopes.slice().sort(), ['notify:read', 'notify:write'])
  const created = await request(base, '/v1/notifications', { token, method: 'POST', body: body('body') })
  assert.equal(created.status, 201)
  const read = await request(base, '/v1/notifications/' + created.json.id, { token })
  assert.equal(read.status, 200)
  assert.equal(read.json.title, 'Essai local')
  const revoked = await request(base, '/v1/admin/keys/' + key.id + '/revoke', { token: ADMIN, method: 'POST', body: {} })
  assert.equal(revoked.status, 200)
  assert.equal((await request(base, '/v1/me', { token })).status, 401)
})
