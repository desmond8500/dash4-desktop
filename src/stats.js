'use strict'
// Statistiques de Dash4 Desktop pour le tableau de bord : disponibilité du serveur principal, bascules,
// temps passé en mode local, requêtes de la passerelle, postes connectés. Les cumuls sont gardés sur le disque.

const fs = require('node:fs')
const path = require('node:path')

const CLIENT_WINDOW_MS = 15 * 60000
const SWITCH_LOG = 200

/** Minutes passées en mode local depuis `since` (fonction pure, testée). */
function localMinutes(switches, since, now = Date.now()) {
  let total = 0
  let localFrom = null
  // État au début de la période : celui de la dernière bascule avant `since`
  for (const s of switches) {
    const t = Date.parse(s.at)
    if (t <= since) localFrom = s.to === 'local' ? since : null
  }
  for (const s of switches) {
    const t = Date.parse(s.at)
    if (t <= since || t > now) continue
    if (s.to === 'local' && localFrom === null) localFrom = t
    if (s.to === 'online' && localFrom !== null) {
      total += t - localFrom
      localFrom = null
    }
  }
  if (localFrom !== null) total += now - localFrom
  return Math.round(total / 60000)
}

class Stats {
  constructor(dir, now = () => Date.now()) {
    this.file = path.join(dir, 'stats.json')
    this.now = now
    this.startedAt = new Date(now()).toISOString()
    const saved = readJson(this.file)
    this.persisted = {
      since: saved.since || this.startedAt,
      switches: Array.isArray(saved.switches) ? saved.switches : [],
      requests: { online: 0, local: 0, web: 0, storage: 0, errors: 0, ...(saved.requests || {}) },
    }
    this.session = { online: 0, local: 0, web: 0, storage: 0, errors: 0 }
    this.checks = { ok: 0, failed: 0, lastLatencyMs: null, latencies: [] }
    this.apiTimes = []
    this.clients = new Map()
    this.dirty = false
  }

  /** Une requête servie par la passerelle. */
  recordRequest({ kind, target, ip, status, ms }) {
    const key = kind === 'api' ? target : kind
    if (!(key in this.session)) return
    this.session[key]++
    this.persisted.requests[key]++
    if (status >= 500) {
      this.session.errors++
      this.persisted.requests.errors++
    }
    if (kind === 'api') {
      this.apiTimes.push(ms)
      if (this.apiTimes.length > 200) this.apiTimes.shift()
    }
    if (ip) this.clients.set(normalizeIp(ip), this.now())
    this.dirty = true
  }

  /** Une vérification du serveur principal. */
  recordCheck(ok, ms) {
    if (ok) {
      this.checks.ok++
      this.checks.lastLatencyMs = ms
      this.checks.latencies.push(ms)
      if (this.checks.latencies.length > 60) this.checks.latencies.shift()
    } else {
      this.checks.failed++
      this.checks.lastLatencyMs = null
    }
  }

  recordSwitch(to) {
    this.persisted.switches.push({ at: new Date(this.now()).toISOString(), to })
    this.persisted.switches = this.persisted.switches.slice(-SWITCH_LOG)
    this.dirty = true
    this.save()
  }

  save() {
    if (!this.dirty) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.persisted))
      fs.renameSync(this.file + '.tmp', this.file)
      this.dirty = false
    } catch {
      // statistiques facultatives
    }
  }

  snapshot() {
    const now = this.now()
    const recent = [...this.clients.entries()].filter(([, t]) => now - t <= CLIENT_WINDOW_MS)
    const totalChecks = this.checks.ok + this.checks.failed
    const toLocal = this.persisted.switches.filter((s) => s.to === 'local')
    return {
      startedAt: this.startedAt,
      since: this.persisted.since,
      session: { ...this.session },
      total: { ...this.persisted.requests },
      apiAvgMs: avg(this.apiTimes),
      online: {
        availability: totalChecks ? Math.round((this.checks.ok / totalChecks) * 1000) / 10 : null,
        checks: totalChecks,
        lastLatencyMs: this.checks.lastLatencyMs,
        avgLatencyMs: avg(this.checks.latencies),
      },
      switches: {
        count: toLocal.length,
        last: this.persisted.switches.at(-1) || null,
        recent: this.persisted.switches.slice(-10).reverse(),
        localMinutes7d: localMinutes(this.persisted.switches, now - 7 * 86400000, now),
        localMinutes30d: localMinutes(this.persisted.switches, now - 30 * 86400000, now),
      },
      clients: recent.map(([ip, t]) => ({ ip, lastSeen: new Date(t).toISOString() })).sort((a, b) => a.ip.localeCompare(b.ip)),
    }
  }
}

function normalizeIp(ip) {
  const s = String(ip).replace(/^::ffff:/, '')
  return s === '::1' ? '127.0.0.1' : s
}

function avg(list) {
  return list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

module.exports = { Stats, localMinutes }
