'use strict'
// Choix du serveur : en ligne ou local. En mode « auto », on bascule sur le serveur local après
// plusieurs échecs du serveur principal, et on revient seul quand il répond de nouveau.

const { EventEmitter } = require('node:events')
const { request } = require('./http')

const FAILURES_BEFORE_LOCAL = 2
const SUCCESSES_BEFORE_ONLINE = 2

/**
 * Décide la cible à partir du réglage et de l'état (fonction pure, testée).
 * @param {'auto'|'online'|'local'} setting
 * @param {{ onlineUp: boolean, localReady: boolean, current: 'online'|'local' }} state
 * @returns {'online'|'local'}
 */
function decideTarget(setting, { onlineUp, localReady, current }) {
  if (setting === 'online') return 'online'
  if (setting === 'local') return 'local'
  if (onlineUp) return 'online'
  if (localReady) return 'local'
  return current
}

class ServerMonitor extends EventEmitter {
  /**
   * @param {{ getSettings: () => any, isLocalReady: () => boolean, check?: (url: string) => Promise<boolean>, intervalMs?: number }} opts
   */
  constructor({ getSettings, isLocalReady, check = checkHealth, intervalMs = 15000 }) {
    super()
    this.getSettings = getSettings
    this.isLocalReady = isLocalReady
    this.check = check
    this.intervalMs = intervalMs
    this.target = 'online'
    this.onlineUp = true
    this.failures = 0
    this.successes = 0
    this.lastCheck = null
    this.timer = null
    this.running = null
  }

  start() {
    this.stop()
    void this.tick()
    this.timer = setInterval(() => void this.tick(), this.intervalMs)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Vérifie tout de suite (ex. après une erreur de la passerelle). */
  checkNow() {
    return this.tick()
  }

  async tick() {
    if (this.running) return this.running
    this.running = (async () => {
      const settings = this.getSettings()
      const started = Date.now()
      const ok = await this.check(settings.onlineUrl).catch(() => false)
      this.lastCheck = new Date().toISOString()
      this.emit('check', ok, Date.now() - started)
      if (ok) {
        this.failures = 0
        this.successes++
        if (!this.onlineUp && this.successes >= SUCCESSES_BEFORE_ONLINE) this.onlineUp = true
      } else {
        this.successes = 0
        this.failures++
        if (this.onlineUp && this.failures >= FAILURES_BEFORE_LOCAL) this.onlineUp = false
      }
      this.refresh()
    })()
    try {
      await this.running
    } finally {
      this.running = null
    }
  }

  /** Recalcule la cible (après un changement de réglage ou du serveur local). */
  refresh() {
    const next = decideTarget(this.getSettings().serverMode, {
      onlineUp: this.onlineUp,
      localReady: this.isLocalReady(),
      current: this.target,
    })
    if (next !== this.target) {
      const previous = this.target
      this.target = next
      this.emit('target', next, previous)
    }
    this.emit('status', this.status())
  }

  status() {
    return { target: this.target, onlineUp: this.onlineUp, lastCheck: this.lastCheck }
  }
}

async function checkHealth(onlineUrl) {
  const res = await request(onlineUrl + '/api/v1/health', { timeout: 6000 })
  return res.status === 200 && res.json?.status === 'ok'
}

module.exports = { ServerMonitor, decideTarget, checkHealth }
