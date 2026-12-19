const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { createGateway, safeJoin, CLIENT_TAG } = require('../src/gateway')

let online, local, gateway, base
let target = 'online'
let localReady = true
const requests = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd4gw-'))
const webDir = path.join(dir, 'web')
const publicDir = path.join(dir, 'public')

function upstream(name) {
  return http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      res.writeHead(name === 'local' && req.method !== 'GET' ? 503 : 200, { 'Content-Type': 'application/json', 'X-Upstream': name })
      res.end(JSON.stringify({ name, url: req.url, method: req.method, auth: req.headers.authorization || null, origin: req.headers.origin || null, body }))
    })
  })
}

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)))

before(async () => {
  fs.mkdirSync(path.join(webDir, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><head><title>Dash4</title></head><body></body></html>')
  fs.writeFileSync(path.join(webDir, 'assets', 'app-1.js'), 'console.log(1)')
  fs.mkdirSync(path.join(publicDir, 'logos'), { recursive: true })
  fs.writeFileSync(path.join(publicDir, 'logos', 'l.png'), 'PNG')
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'secret')
  fs.writeFileSync(path.join(dir, 'client.js'), '/* client */')
  online = upstream('online')
  local = upstream('local')
  const onlineUrl = await listen(online)
  const localUrl = await listen(local)
  gateway = createGateway({
    webDir,
    clientScript: path.join(dir, 'client.js'),
    getTarget: () => target,
    getSettings: () => ({ onlineUrl }),
    isLocalReady: () => localReady,
    localApiUrl: () => localUrl,
    localPublicDir: () => publicDir,
    status: () => ({ target }),
    onRequest: (info) => requests.push(info),
  })
  base = await listen(gateway)
})

after(() => {
  for (const s of [online, local, gateway]) s.close()
})

test('sert l\'interface avec le script du poste, et index.html pour toutes les routes', async () => {
  for (const p of ['/', '/projets/12', '/index.html']) {
    const res = await fetch(base + p)
    assert.equal(res.status, 200)
    const html = await res.text()
    assert.ok(html.includes(CLIENT_TAG), p)
  }
  const asset = await fetch(base + '/assets/app-1.js')
  assert.match(asset.headers.get('cache-control'), /immutable/)
  assert.equal(await asset.text(), 'console.log(1)')
  assert.equal(await (await fetch(base + '/__desktop/client.js')).text(), '/* client */')
})

test('transmet /api au serveur principal, puis au serveur local', async () => {
  target = 'online'
  let res = await fetch(base + '/api/v1/clients?page=2', { headers: { Authorization: 'Bearer t', Origin: 'http://ailleurs' } })
  let body = await res.json()
  assert.equal(body.name, 'online')
  assert.equal(body.url, '/api/v1/clients?page=2')
  assert.equal(body.auth, 'Bearer t')
  assert.equal(body.origin, null)
  assert.equal(res.headers.get('x-dash4-target'), 'online')

  res = await fetch(base + '/api/v1/me', { method: 'PATCH', body: '{"a":1}', headers: { 'Content-Type': 'application/json' } })
  body = await res.json()
  assert.equal(body.method, 'PATCH')
  assert.equal(body.body, '{"a":1}')

  target = 'local'
  res = await fetch(base + '/api/v1/clients')
  assert.equal((await res.json()).name, 'local')
  res = await fetch(base + '/api/v1/clients', { method: 'POST', body: '{}' })
  assert.equal(res.status, 503)

  localReady = false
  res = await fetch(base + '/api/v1/clients')
  assert.equal(res.status, 503)
  assert.match((await res.json()).message, /pas encore prêt/)
  localReady = true
  target = 'online'
})

test('fichiers publics du serveur local, sans sortir du dossier', async () => {
  target = 'local'
  assert.equal(await (await fetch(base + '/storage/logos/l.png')).text(), 'PNG')
  assert.equal((await fetch(base + '/storage/..%2Fsecret.txt')).status, 404)
  // L'URL est normalisée (/secret.txt) : c'est l'interface qui répond, jamais le fichier
  assert.notEqual(await (await fetch(base + '/storage/%2e%2e/secret.txt')).text(), 'secret')
  target = 'online'
  assert.equal((await (await fetch(base + '/storage/logos/l.png')).json()).name, 'online')
})

test('serveur principal injoignable : message en français', async () => {
  const dead = createGateway({
    webDir,
    clientScript: path.join(dir, 'client.js'),
    getTarget: () => 'online',
    getSettings: () => ({ onlineUrl: 'http://127.0.0.1:1' }),
    isLocalReady: () => false,
    localApiUrl: () => '',
    localPublicDir: () => publicDir,
    status: () => ({}),
    onUpstreamError: (t) => (dead.lastError = t),
  })
  const url = await listen(dead)
  const res = await fetch(url + '/api/v1/health')
  assert.equal(res.status, 502)
  assert.match((await res.json()).message, /Serveur principal injoignable/)
  assert.equal(dead.lastError, 'online')
  dead.close()
})

test('safeJoin refuse de sortir du dossier', () => {
  assert.equal(safeJoin('/srv/web', '../etc/passwd'), path.resolve('/srv/web/etc/passwd'))
  assert.equal(safeJoin('/srv/web', '%00'), null)
  assert.equal(safeJoin('/srv/web', '%E0%A4%A'), null)
})

test('compte les requêtes servies (sauf celles du poste)', async () => {
  requests.length = 0
  target = 'online'
  await (await fetch(base + '/api/v1/clients')).text()
  await (await fetch(base + '/projets')).text()
  await (await fetch(base + '/__desktop/status')).text()
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(requests.map((r) => [r.kind, r.target, r.status]), [['api', 'online', 200], ['web', 'online', 200]])
  assert.ok(requests.every((r) => typeof r.ms === 'number' && r.ip))
})
