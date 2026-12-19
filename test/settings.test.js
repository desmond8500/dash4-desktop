const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { SettingsStore, normalize, DEFAULTS } = require('../src/settings')

test('réglages par défaut, valeurs invalides corrigées', () => {
  const s = normalize({ port: 80, serverMode: 'nimporte', onlineUrl: 'https://api.exemple.sn/api/', localServer: { syncIntervalMinutes: 1, enabled: 'oui' }, inconnu: 1 })
  assert.equal(s.port, DEFAULTS.port)
  assert.equal(s.serverMode, 'auto')
  assert.equal(s.onlineUrl, 'https://api.exemple.sn')
  assert.equal(s.localServer.syncIntervalMinutes, 30)
  assert.equal(s.localServer.enabled, true)
  assert.equal(s.inconnu, undefined)
})

test('enregistre, prévient et garde les secrets à part', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd4set-'))
  const fake = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from([...Buffer.from(s)].reverse()), decryptString: (b) => Buffer.from([...b].reverse()).toString() }
  const store = new SettingsStore(dir, fake)
  let seen = null
  store.onChange((now, before) => (seen = [now.port, before.port]))
  store.update({ port: 9090, localServer: { adminEmail: 'admin@exemple.sn' } })
  assert.deepEqual(seen, [9090, 8484])
  assert.equal(new SettingsStore(dir, fake).get().localServer.adminEmail, 'admin@exemple.sn')
  assert.equal(new SettingsStore(dir, fake).get().localServer.phpPort, 8485)

  store.setSecret('syncToken', '12|abc')
  assert.equal(store.getSecret('syncToken'), '12|abc')
  assert.ok(!fs.readFileSync(path.join(dir, 'secrets.bin')).toString().includes('12|abc'))
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('12|abc'))
  store.setSecret('syncToken', null)
  assert.equal(store.hasSecret('syncToken'), false)
})
