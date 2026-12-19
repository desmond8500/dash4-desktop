const { test } = require('node:test')
const assert = require('node:assert/strict')
const { planFiles, isSafeRelative, otherDatabase } = require('../src/local/sync')
const { pickStaticPhp, pickMariadb } = require('../src/local/components')
const { buildEnv, syncCode } = require('../src/local/laravel')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

test('fichiers à copier et à supprimer', () => {
  const manifest = [
    { disk: 'local', path: 'documents/a.pdf', size: 10, modified: 1 },
    { disk: 'local', path: 'documents/b.pdf', size: 20, modified: 2 },
    { disk: 'public', path: 'logos/c.png', size: 5, modified: 3 },
    { disk: 'local', path: '../.env', size: 1, modified: 1 },
    { disk: 'autre', path: 'x', size: 1, modified: 1 },
  ]
  const known = {
    'local:documents/a.pdf': { size: 10, modified: 1 },
    'local:documents/b.pdf': { size: 20, modified: 1 },
    'local:documents/vieux.pdf': { size: 1, modified: 1 },
  }
  const { toDownload, toDelete } = planFiles(manifest, known, () => true)
  assert.deepEqual(toDownload.map((f) => f.path), ['documents/b.pdf', 'logos/c.png'])
  assert.deepEqual(toDelete, ['local:documents/vieux.pdf'])
  // Fichier connu mais effacé sur le poste : copié de nouveau
  assert.deepEqual(planFiles(manifest.slice(0, 1), known, () => false).toDownload.length, 1)
})

test('chemins sûrs et base de rechange', () => {
  assert.ok(isSafeRelative('a/b/c.pdf'))
  for (const p of ['', '/etc/passwd', 'a/../b', 'a//b', 'a\\b', './a']) assert.ok(!isSafeRelative(p), p)
  assert.equal(otherDatabase(null), 'dash4_a')
  assert.equal(otherDatabase('dash4_a'), 'dash4_b')
  assert.equal(otherDatabase('dash4_b'), 'dash4_a')
})

test('dernière version de PHP 8.4 et archive de MariaDB', () => {
  const html = '<a href="php-8.4.2-cli-linux-x86_64.tar.gz">x</a><a href="php-8.4.14-cli-linux-x86_64.tar.gz">y</a><a href="php-8.3.30-cli-linux-x86_64.tar.gz">z</a><a href="php-8.4.20-fpm-linux-x86_64.tar.gz">w</a>'
  assert.deepEqual(pickStaticPhp(html), { file: 'php-8.4.14-cli-linux-x86_64.tar.gz', version: '8.4.14' })
  assert.equal(pickStaticPhp('rien'), null)

  const api = { releases: { '11.8.3': { files: [
    { file_name: 'mariadb-11.8.3-winx64.zip', file_download_url: 'https://dl/win.zip', checksum: { sha256sum: 'abc' } },
    { file_name: 'mariadb-11.8.3-linux-systemd-x86_64.tar.gz', file_download_url: 'https://dl/linux.tgz' },
    { file_name: 'mariadb-11.8.3-winx64.msi' },
  ] } } }
  assert.deepEqual(pickMariadb(api, 'win32'), { url: 'https://dl/win.zip', file: 'mariadb-11.8.3-winx64.zip', version: '11.8.3', sha256: 'abc' })
  assert.equal(pickMariadb(api, 'linux').url, 'https://dl/linux.tgz')
  assert.equal(pickMariadb({}, 'linux'), null)
})

test('.env du serveur local : consultation seule, aucun e-mail envoyé', () => {
  const env = buildEnv({ appKey: 'base64:abc+/=', appUrl: 'http://192.168.1.10:8484', dbPort: 3307, database: 'dash4_b' })
  assert.match(env, /^DASH4_READ_ONLY=true$/m)
  assert.match(env, /^MAIL_MAILER=log$/m)
  assert.match(env, /^DB_DATABASE=dash4_b$/m)
  assert.match(env, /^DB_PORT=3307$/m)
  assert.match(env, /^APP_KEY=base64:abc\+\/=$/m)
  assert.match(buildEnv({ appKey: 'a b"c', appUrl: 'x', dbPort: 1, database: 'd' }), /^APP_KEY="a b\\"c"$/m)
})

test('mise à jour du code de l\'API sans toucher aux fichiers ni au .env', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'd4api-'))
  const src = path.join(root, 'src')
  const dest = path.join(root, 'dest')
  fs.mkdirSync(path.join(src, 'app'), { recursive: true })
  fs.writeFileSync(path.join(src, 'artisan'), 'v2')
  fs.writeFileSync(path.join(src, 'app', 'New.php'), 'new')
  fs.mkdirSync(path.join(dest, 'app'), { recursive: true })
  fs.writeFileSync(path.join(dest, 'app', 'Old.php'), 'old')
  fs.mkdirSync(path.join(dest, 'storage', 'app', 'private'), { recursive: true })
  fs.writeFileSync(path.join(dest, 'storage', 'app', 'private', 'plan.pdf'), 'pdf')
  fs.writeFileSync(path.join(dest, '.env'), 'APP_KEY=x')
  syncCode(src, dest)
  assert.equal(fs.readFileSync(path.join(dest, 'artisan'), 'utf8'), 'v2')
  assert.ok(fs.existsSync(path.join(dest, 'app', 'New.php')))
  assert.ok(!fs.existsSync(path.join(dest, 'app', 'Old.php')))
  assert.equal(fs.readFileSync(path.join(dest, 'storage', 'app', 'private', 'plan.pdf'), 'utf8'), 'pdf')
  assert.equal(fs.readFileSync(path.join(dest, '.env'), 'utf8'), 'APP_KEY=x')
  assert.ok(fs.existsSync(path.join(dest, 'storage', 'framework', 'views')))
})
