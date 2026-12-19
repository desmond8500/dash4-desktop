const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Stats, localMinutes } = require('../src/stats')
const { syncLevel } = require('../src/local/sync')

const T0 = Date.parse('2026-12-01T00:00:00Z')
const at = (min) => new Date(T0 + min * 60000).toISOString()

test('temps passé en mode local', () => {
  const switches = [{ at: at(10), to: 'local' }, { at: at(40), to: 'online' }, { at: at(100), to: 'local' }]
  assert.equal(localMinutes(switches, T0, T0 + 130 * 60000), 30 + 30)
  // Période commencée pendant une coupure
  assert.equal(localMinutes(switches, T0 + 20 * 60000, T0 + 50 * 60000), 20)
  assert.equal(localMinutes([], T0, T0 + 60000), 0)
})

test('requêtes, vérifications, bascules et postes connectés', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd4stats-'))
  let now = T0
  const s = new Stats(dir, () => now)
  s.recordRequest({ kind: 'api', target: 'online', ip: '::ffff:192.168.1.20', status: 200, ms: 100 })
  s.recordRequest({ kind: 'api', target: 'local', ip: '::1', status: 503, ms: 20 })
  s.recordRequest({ kind: 'web', target: 'online', ip: '127.0.0.1', status: 200, ms: 1 })
  s.recordCheck(true, 80)
  s.recordCheck(false, 6000)
  s.recordSwitch('local')
  now += 20 * 60000
  s.recordRequest({ kind: 'storage', target: 'local', ip: '192.168.1.30', status: 200, ms: 5 })
  const snap = s.snapshot()
  assert.deepEqual(snap.session, { online: 1, local: 1, web: 1, storage: 1, errors: 1 })
  assert.equal(snap.apiAvgMs, 60)
  assert.equal(snap.online.availability, 50)
  assert.equal(snap.switches.count, 1)
  assert.equal(snap.switches.localMinutes7d, 20)
  // Les postes vus il y a plus de 15 minutes ne comptent plus
  assert.deepEqual(snap.clients.map((c) => c.ip), ['192.168.1.30'])
  s.save()
  const again = new Stats(dir, () => now).snapshot()
  assert.equal(again.total.online, 1)
  assert.equal(again.session.online, 0)
  assert.equal(again.switches.count, 1)
})

test('niveau de synchronisation', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  const files = { 'local:a': { size: 10 }, 'local:b': { size: 30 } }
  assert.equal(syncLevel({ lastSync: null, files: {} }, 30, now).level, 'never')
  const fresh = syncLevel({ lastSync: '2026-12-01T11:40:00Z', files, remote: { files: 4 } }, 30, now)
  assert.deepEqual([fresh.level, fresh.ageMinutes, fresh.filesPercent, fresh.localBytes], ['fresh', 20, 50, 40])
  assert.equal(syncLevel({ lastSync: '2026-12-01T10:30:00Z', files }, 30, now).level, 'late')
  assert.equal(syncLevel({ lastSync: '2026-11-30T12:00:00Z', files }, 30, now).level, 'stale')
  assert.equal(syncLevel({ lastSync: '2026-12-01T11:59:00Z', files: {}, remote: { files: 0 } }, 30, now).filesPercent, 100)
})
