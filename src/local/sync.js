'use strict'
// Copie des données du serveur principal vers le serveur local (compte administrateur) :
// la base entière (rejouée dans une base « de rechange », puis bascule) et les fichiers qui ont changé.

const fs = require('node:fs')
const path = require('node:path')
const { request, download } = require('../http')

const HISTORY_SIZE = 50
const DEVICE_NAME = 'Dash4 Desktop (serveur local de secours)'

class SyncError extends Error {
  constructor(message, { auth = false } = {}) {
    super(message)
    this.auth = auth
  }
}

/** Connexion du compte de synchronisation : rend le jeton, après avoir vérifié le droit. */
async function login(onlineUrl, email, password) {
  const res = await request(onlineUrl + '/api/v1/auth/login', {
    method: 'POST',
    body: { email, password, device_name: DEVICE_NAME },
  })
  if (res.status !== 200 || !res.json?.token) {
    throw new SyncError(res.json?.message || res.json?.errors?.email?.[0] || `Connexion refusée (HTTP ${res.status}).`)
  }
  const token = res.json.token
  const check = await request(onlineUrl + '/api/v1/local-server/status', { headers: auth(token) })
  if (check.status === 403) {
    throw new SyncError('Ce compte n\'a pas le droit de copier les données : utilisez un compte administrateur.')
  }
  if (check.status !== 200) {
    throw new SyncError(`Le serveur principal ne propose pas encore la copie pour le serveur local (HTTP ${check.status}) : mettez l'API à jour.`)
  }
  return { token, user: res.json.user }
}

async function logout(onlineUrl, token) {
  await request(onlineUrl + '/api/v1/auth/logout', { method: 'POST', headers: auth(token) }).catch(() => {})
}

function auth(token) {
  return { Authorization: 'Bearer ' + token }
}

/** Base inactive où rejouer la prochaine copie. */
function otherDatabase(active) {
  return active === 'dash4_a' ? 'dash4_b' : 'dash4_a'
}

/**
 * Fichiers à télécharger et à supprimer (fonction pure, testée).
 * @param {Array<{disk: string, path: string, size: number, modified: number}>} manifest
 * @param {Record<string, {size: number, modified: number}>} known état de la dernière copie
 * @param {(disk: string, p: string) => boolean} existsLocally
 */
function planFiles(manifest, known, existsLocally) {
  const toDownload = []
  const seen = new Set()
  for (const f of manifest) {
    if (!isSafeRelative(f.path) || !['local', 'public'].includes(f.disk)) continue
    const key = `${f.disk}:${f.path}`
    seen.add(key)
    const k = known[key]
    if (!k || k.size !== f.size || k.modified !== f.modified || !existsLocally(f.disk, f.path)) toDownload.push(f)
  }
  const toDelete = Object.keys(known).filter((key) => !seen.has(key))
  return { toDownload, toDelete }
}

function isSafeRelative(p) {
  return typeof p === 'string' && p !== '' && !p.startsWith('/') && !p.includes('\\') && !p.includes('\0')
    && !p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')
}

class Synchronizer {
  /**
   * @param {{ onlineUrl: () => string, token: () => string|null, mariadb: import('./mariadb').MariaDB,
   *   laravel: import('./laravel').Laravel, stateDir: string, tmpDir: string,
   *   writeEnv: (database: string) => void, report: (msg: string, progress?: number) => void, log: (s: string) => void }} deps
   */
  constructor(deps) {
    this.deps = deps
    this.stateFile = path.join(deps.stateDir, 'sync-state.json')
    this.state = readJson(this.stateFile, { activeDatabase: null, lastSync: null, files: {} })
  }

  get activeDatabase() {
    return this.state.activeDatabase
  }

  get lastSync() {
    return this.state.lastSync
  }

  save() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true })
    fs.writeFileSync(this.stateFile + '.tmp', JSON.stringify(this.state))
    fs.renameSync(this.stateFile + '.tmp', this.stateFile)
  }

  async run() {
    const started = Date.now()
    const entry = { at: new Date(started).toISOString(), ok: false }
    try {
      const token = this.deps.token()
      if (!token) throw new SyncError('Aucun compte de synchronisation : connectez un compte administrateur dans les réglages.', { auth: true })
      const db = await this.syncDatabase(token)
      const files = await this.syncFiles(token)
      Object.assign(entry, { ok: true, ...db, ...files })
      this.state.lastSync = new Date().toISOString()
      return this.state.lastSync
    } catch (e) {
      entry.error = e.message
      throw e
    } finally {
      entry.durationMs = Date.now() - started
      this.state.history = [entry, ...(this.state.history || [])].slice(0, HISTORY_SIZE)
      this.save()
    }
  }

  async syncDatabase(token) {
    const { mariadb, laravel, report, writeEnv } = this.deps
    const base = this.deps.onlineUrl()
    fs.mkdirSync(this.deps.tmpDir, { recursive: true })
    const file = path.join(this.deps.tmpDir, 'dash4-base.sql.gz')
    report('Copie de la base…', 0)
    let size = 0
    try {
      ;({ size } = await download(base + '/api/v1/local-server/database', file, {
        headers: { ...auth(token), Accept: 'application/gzip' },
        timeout: 10 * 60 * 1000,
        onProgress: (d) => report(`Copie de la base… ${(d / 1048576).toFixed(1)} Mo`),
      }))
    } catch (e) {
      if (e.status === 401) throw new SyncError('Le compte de synchronisation n\'est plus connecté : reconnectez-le dans les réglages.', { auth: true })
      if (e.status === 403) throw new SyncError('Le compte de synchronisation n\'a plus le droit de copier les données.', { auth: true })
      throw e
    }

    const target = otherDatabase(this.state.activeDatabase)
    report('Import de la base…')
    await mariadb.query(`DROP DATABASE IF EXISTS \`${target}\`; CREATE DATABASE \`${target}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`)
    await mariadb.importGz(file, target)
    fs.rmSync(file, { force: true })

    // Schéma au niveau du code livré (si l'API de l'application est plus récente que celle du serveur)
    report('Mise à niveau du schéma…')
    await laravel.artisan(['migrate', '--force'], { DB_DATABASE: target, DASH4_READ_ONLY: 'false' }).catch((e) => this.deps.log('migrate : ' + e.message))

    // Bascule sur la nouvelle copie
    writeEnv(target)
    this.state.activeDatabase = target
    this.save()
    await laravel.restart()
    return { dbBytes: size }
  }

  async syncFiles(token) {
    const { laravel, report } = this.deps
    const base = this.deps.onlineUrl()
    const res = await request(base + '/api/v1/local-server/files', { headers: auth(token), timeout: 120000 })
    if (res.status !== 200 || !Array.isArray(res.json?.data)) throw new SyncError(`Liste des fichiers indisponible (HTTP ${res.status}).`)
    const roots = { local: path.join(laravel.dir, 'storage', 'app', 'private'), public: path.join(laravel.dir, 'storage', 'app', 'public') }
    const localPath = (disk, p) => path.join(roots[disk], ...p.split('/'))
    const { toDownload, toDelete } = planFiles(res.json.data, this.state.files, (d, p) => fs.existsSync(localPath(d, p)))

    let done = 0
    let bytes = 0
    const queue = [...toDownload]
    const errors = []
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const dest = localPath(f.disk, f.path)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        const url = `${base}/api/v1/local-server/files/${f.disk}/${f.path.split('/').map(encodeURIComponent).join('/')}`
        try {
          bytes += (await download(url, dest, { headers: auth(token), timeout: 120000 })).size
          this.state.files[`${f.disk}:${f.path}`] = { size: f.size, modified: f.modified }
        } catch (e) {
          errors.push(`${f.path} : ${e.message}`)
        }
        done++
        report(`Copie des fichiers… ${done}/${toDownload.length}`, toDownload.length ? done / toDownload.length : 1)
        if (done % 50 === 0) this.save()
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])

    for (const key of toDelete) {
      const [disk, ...rest] = key.split(':')
      const p = rest.join(':')
      if (roots[disk] && isSafeRelative(p)) fs.rmSync(localPath(disk, p), { force: true })
      delete this.state.files[key]
    }
    const remote = res.json.data.filter((f) => isSafeRelative(f.path) && roots[f.disk])
    this.state.remote = { files: remote.length, bytes: remote.reduce((n, f) => n + (f.size || 0), 0), at: new Date().toISOString() }
    this.state.failedFiles = errors.slice(0, 50)
    this.save()
    if (errors.length) this.deps.log(`${errors.length} fichier(s) non copiés :\n` + errors.slice(0, 20).join('\n'))
    return { filesRemote: remote.length, filesDownloaded: toDownload.length - errors.length, filesDeleted: toDelete.length, filesFailed: errors.length, filesBytes: bytes }
  }
}

/**
 * Niveau de synchronisation (fonction pure, testée) : âge de la copie, fichiers présents sur le poste.
 * @param {{ lastSync: string|null, files: Record<string, {size: number}>, remote?: {files: number, bytes: number} }} state
 */
function syncLevel(state, intervalMinutes, now = Date.now()) {
  const local = Object.values(state.files || {})
  const localFiles = local.length
  const localBytes = local.reduce((n, f) => n + (f.size || 0), 0)
  const remoteFiles = state.remote?.files ?? null
  const filesPercent = remoteFiles ? Math.min(100, Math.round((Math.min(localFiles, remoteFiles) / remoteFiles) * 1000) / 10) : remoteFiles === 0 ? 100 : null
  if (!state.lastSync) return { level: 'never', label: 'Jamais copiée', ageMinutes: null, localFiles, localBytes, remoteFiles, filesPercent }
  const ageMinutes = Math.max(0, Math.round((now - Date.parse(state.lastSync)) / 60000))
  const [level, label] = ageMinutes <= intervalMinutes * 1.5 ? ['fresh', 'À jour'] : ageMinutes <= intervalMinutes * 4 ? ['late', 'En retard'] : ['stale', 'Ancienne']
  return { level, label, ageMinutes, localFiles, localBytes, remoteFiles, filesPercent }
}

function readJson(file, fallback) {
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) }
  } catch {
    return fallback
  }
}

module.exports = { Synchronizer, SyncError, login, logout, planFiles, otherDatabase, isSafeRelative, syncLevel }
