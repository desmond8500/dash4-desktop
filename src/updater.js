'use strict'
// Mises à jour automatiques : versions publiées sur GitHub Releases (desmond8500/dash4-desktop).
// Windows (installeur NSIS) et Linux (AppImage). Le paquet .deb se met à jour avec le gestionnaire de paquets.

const { EventEmitter } = require('node:events')
const { app } = require('electron')

class Updater extends EventEmitter {
  constructor(log = () => {}) {
    super()
    this.log = log
    this.state = { status: 'idle', version: null, message: '' }
    this.timer = null
    this.autoUpdater = null
  }

  get supported() {
    if (!app.isPackaged) return false
    if (process.platform === 'linux' && !process.env.APPIMAGE) return false
    return true
  }

  #set(patch) {
    Object.assign(this.state, patch)
    this.emit('status', { ...this.state })
  }

  init({ auto }) {
    if (!this.supported) {
      this.#set({ status: 'unsupported', message: app.isPackaged ? 'Mises à jour par le gestionnaire de paquets (.deb).' : 'Version de développement.' })
      return
    }
    const { autoUpdater } = require('electron-updater')
    this.autoUpdater = autoUpdater
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.logger = { info: this.log, warn: this.log, error: this.log, debug: () => {} }
    autoUpdater.on('checking-for-update', () => this.#set({ status: 'checking', message: 'Recherche d\'une mise à jour…' }))
    autoUpdater.on('update-not-available', () => this.#set({ status: 'up-to-date', message: 'Dash4 Desktop est à jour.' }))
    autoUpdater.on('update-available', (i) => this.#set({ status: 'downloading', version: i.version, message: `Téléchargement de la version ${i.version}…` }))
    autoUpdater.on('download-progress', (p) => this.#set({ message: `Téléchargement de la version ${this.state.version} : ${Math.round(p.percent)} %` }))
    autoUpdater.on('update-downloaded', (i) => {
      this.#set({ status: 'ready', version: i.version, message: `Version ${i.version} prête : redémarrez Dash4 Desktop pour l'installer.` })
      this.emit('downloaded', i.version)
    })
    autoUpdater.on('error', (e) => this.#set({ status: 'error', message: 'Mise à jour impossible : ' + (e?.message || e) }))
    this.configure({ auto })
  }

  configure({ auto }) {
    clearInterval(this.timer)
    this.timer = null
    if (!this.autoUpdater || !auto) return
    setTimeout(() => this.check(), 30000).unref()
    this.timer = setInterval(() => this.check(), 6 * 3600 * 1000)
  }

  async check() {
    if (!this.autoUpdater) return this.state
    try {
      await this.autoUpdater.checkForUpdates()
    } catch (e) {
      this.#set({ status: 'error', message: 'Mise à jour impossible : ' + e.message })
    }
    return this.state
  }

  installNow() {
    this.autoUpdater?.quitAndInstall(false, true)
  }
}

module.exports = { Updater }
