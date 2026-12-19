const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ServerMonitor, decideTarget } = require('../src/monitor')

test('choix du serveur', () => {
  assert.equal(decideTarget('online', { onlineUp: false, localReady: true, current: 'online' }), 'online')
  assert.equal(decideTarget('local', { onlineUp: true, localReady: false, current: 'online' }), 'local')
  assert.equal(decideTarget('auto', { onlineUp: true, localReady: true, current: 'local' }), 'online')
  assert.equal(decideTarget('auto', { onlineUp: false, localReady: true, current: 'online' }), 'local')
  assert.equal(decideTarget('auto', { onlineUp: false, localReady: false, current: 'online' }), 'online')
})

test('bascule après deux échecs, revient après deux réussites', async () => {
  let up = true
  const m = new ServerMonitor({ getSettings: () => ({ serverMode: 'auto', onlineUrl: 'x' }), isLocalReady: () => true, check: async () => up })
  const events = []
  m.on('target', (t) => events.push(t))
  await m.checkNow()
  up = false
  await m.checkNow()
  assert.equal(m.target, 'online', 'un seul échec ne suffit pas')
  await m.checkNow()
  assert.equal(m.target, 'local')
  up = true
  await m.checkNow()
  assert.equal(m.target, 'local')
  await m.checkNow()
  assert.equal(m.target, 'online')
  assert.deepEqual(events, ['local', 'online'])
})
