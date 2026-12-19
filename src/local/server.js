'use strict'
// Serveur local de secours : installe les composants, démarre MariaDB et l'API (consultation seule),
// et copie régulièrement les données du serveur principal tant qu'il répond.

const { EventEmitter } = require('node:events')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Components } = require('./components')
const { MariaDB } = require('./mariadb')
const { Laravel } = require('./laravel')
const { Synchronizer, SyncError } = require('./sync')

class LocalServer extends EventEmitter {
  /**
   * @param {{ dataDir: string, apiSource: string, settings: import('../settings').SettingsStore,
   *   isOnlineUp: () => boolean, lanAddress: () => string|null }} opts
   */
  constructor({ dataDir, apiSource, settings, isOnlineUp, lanAddress }) {
    super()
    this.dataDir = dataDir
    this.apiSource = apiSource
    this.settings = settings
    this.isOnlineUp = isOnlineUp
    this.lanAddress = lanAddress
    this.logFile = path.join(dataDir, 'logs', 'serveur-local.log')
    this.state = { status: 'stopped', message: '', progress: null, lastSync: null, lastSyncError: null, syncing: false }
    this.mariadb = null
    this.laravel = null
    this.sync = null
    this.timer = null
    this.starting = null
  }

  isReady() {
    return this.state.status === 'ready'
  }

  status() {
    return { ...this.state, enabled: this.settings.get().localServer.enabled, hasAccount: this.settings.hasSecret('syncToken'), hasAppKey: this.settings.hasSecret('appKey') }
  }

  #set(patch) {
    Object.assign(this.state, patch)
    this.emit('status', this.status())
  }

  log(text) {
    try {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true })
      fs.appendFileSync(this.logFile, `[${new Date().toISOString()}] ${String(text).trimEnd()}\n`)
    } catch {
      // journal facultatif
    }
  }

  get publicStorage() {
    return this.laravel?.publicStorage ?? path.join(this.dataDir, 'api', 'storage', 'app', 'public')
  }

  get apiUrl() {
    return this.laravel?.url ?? `http://127.0.0.1:${this.settings.get().localServer.phpPort}`
  }

  start() {
    if (this.starting) return this.starting
    this.starting = this.#start().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  async #start() {
    const s = this.settings.get()
    if (!s.localServer.enabled) {
      this.#set({ status: 'disabled', message: 'Serveur local désactivé dans les réglages.' })
      return
    }
    try {
      this.#set({ status: 'installing', message: 'Préparation du serveur local…', progress: null })
      const report = (message, progress = null) => this.#set({ message, progress })
      const components = new Components(path.join(this.dataDir, 'components'), () => this.settings.get(), report)
      const php = await components.ensurePhp()
      const basedir = await components.ensureMariadb()
      const phpIni = components.phpIni(php)

      this.#set({ status: 'starting', message: 'Démarrage de la base locale…', progress: null })
      this.mariadb = new MariaDB({ basedir, datadir: path.join(this.dataDir, 'mariadb-data'), port: s.localServer.mariadbPort, log: (l) => this.log(l) })
      await this.mariadb.start()

      this.laravel = new Laravel({ source: this.apiSource, dir: path.join(this.dataDir, 'api'), php, phpIni, port: s.localServer.phpPort, log: (l) => this.log(l) })
      this.laravel.installCode()

      this.sync = new Synchronizer({
        onlineUrl: () => this.settings.get().onlineUrl,
        token: () => this.settings.getSecret('syncToken'),
        mariadb: this.mariadb,
        laravel: this.laravel,
        stateDir: this.dataDir,
        tmpDir: path.join(this.dataDir, 'tmp'),
        writeEnv: (db) => this.writeEnv(db),
        report: (message, progress = null) => this.#set({ message, progress }),
        log: (l) => this.log(l),
      })
      this.state.lastSync = this.sync.lastSync

      if (this.sync.activeDatabase) {
        this.writeEnv(this.sync.activeDatabase)
        this.#set({ message: 'Démarrage de l\'API locale…' })
        await this.laravel.start()
        this.#set({ status: 'ready', message: 'Serveur local prêt (consultation seule).', progress: null })
      } else {
        this.#set({ status: 'waiting', message: 'En attente de la première copie des données.', progress: null })
      }
      this.#schedule()
      // Première copie, ou copie en retard au démarrage
      if (!this.sync.activeDatabase || this.#syncDue()) void this.syncNow()
    } catch (e) {
      this.log('Démarrage impossible : ' + (e.stack || e.message))
      this.#set({ status: 'error', message: e.message, progress: null })
    }
  }

  /** .env de l'API locale ; l'adresse suit l'IP du poste (partage réseau) pour les liens des fichiers. */
  writeEnv(database) {
    const s = this.settings.get()
    let appKey = this.settings.getSecret('appKey')
    if (!appKey) {
      // Sans la clé du serveur principal, les informations bancaires chiffrées restent illisibles
      appKey = this.settings.getSecret('localAppKey') || 'base64:' + crypto.randomBytes(32).toString('base64')
      this.settings.setSecret('localAppKey', appKey)
    }
    const host = s.shareOnNetwork ? this.lanAddress() || '127.0.0.1' : '127.0.0.1'
    this.laravel.writeEnv({ appKey, appUrl: `http://${host}:${s.port}`, dbPort: s.localServer.mariadbPort, database })
  }

  #syncDue() {
    const last = this.sync?.lastSync ? Date.parse(this.sync.lastSync) : 0
    return Date.now() - last >= this.settings.get().localServer.syncIntervalMinutes * 60000
  }

  #schedule() {
    clearInterval(this.timer)
    this.timer = setInterval(() => {
      if (this.#syncDue()) void this.syncNow()
    }, 60000)
  }

  /** Copie les données maintenant (seulement si le serveur principal répond). */
  async syncNow({ force = false } = {}) {
    if (!this.sync || this.state.syncing) return
    if (!this.isOnlineUp() && !force) return
    if (!this.settings.hasSecret('syncToken')) {
      this.#set({ lastSyncError: 'Connectez un compte administrateur pour copier les données.' })
      return
    }
    const previous = this.state.status
    this.#set({ syncing: true, lastSyncError: null })
    try {
      const at = await this.sync.run()
      this.#set({ status: 'ready', message: 'Serveur local prêt (consultation seule).', lastSync: at, progress: null })
      this.log('Copie terminée')
    } catch (e) {
      this.log('Copie impossible : ' + (e.stack || e.message))
      if (e instanceof SyncError && e.auth) this.settings.setSecret('syncToken', null)
      // La copie précédente reste en service
      this.#set({ status: this.sync.activeDatabase && this.laravel?.proc ? 'ready' : previous === 'ready' ? 'error' : previous, lastSyncError: e.message, progress: null, message: this.sync.activeDatabase ? 'Serveur local prêt (copie précédente).' : this.state.message })
    } finally {
      this.#set({ syncing: false })
    }
  }

  async stop() {
    clearInterval(this.timer)
    this.timer = null
    await this.laravel?.stop().catch(() => {})
    await this.mariadb?.stop().catch(() => {})
    this.laravel = null
    this.mariadb = null
    this.sync = null
    this.#set({ status: 'stopped', message: '' })
  }

  async restart() {
    await this.stop()
    await this.start()
  }
}

/** Première adresse IPv4 du réseau local, pour les autres postes. */
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address
    }
  }
  return null
}

module.exports = { LocalServer, lanAddress }
