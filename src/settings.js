'use strict'
// Réglages de Dash4 Desktop (fichier JSON dans le dossier de l'application) et secrets chiffrés
// par le système (safeStorage : DPAPI sous Windows, trousseau sous Linux).

const fs = require('node:fs')
const path = require('node:path')

const DEFAULTS = Object.freeze({
  /** Port de la passerelle : fenêtre de Dash4 et, si partagé, les autres postes du bureau. */
  port: 8484,
  /**
   * Ouvrir la passerelle aux autres postes du réseau (http://<ip du poste>:8484). Désactivé par défaut :
   * la passerelle parle en HTTP, mots de passe et jetons des autres postes y passeraient en clair.
   */
  shareOnNetwork: false,
  /** Serveur principal (sans /api). */
  onlineUrl: 'https://api.dash4.yonkou.info',
  /** auto : en ligne, et serveur local quand le serveur principal ne répond plus. */
  serverMode: 'auto',
  localServer: {
    enabled: true,
    syncIntervalMinutes: 30,
    adminEmail: '',
    mariadbPort: 3307,
    phpPort: 8485,
  },
  printing: { direct: false, printer: '' },
  notifications: { enabled: true },
  updates: { auto: true },
  /** Lancer Dash4 Desktop à l'ouverture de session (le serveur local doit tourner en permanence). */
  startAtLogin: true,
  /** Composants du serveur local : adresses de téléchargement ou binaires déjà installés (vide = automatique). */
  components: { phpUrl: '', mariadbUrl: '', phpBinary: '', mariadbDir: '' },
})

const SERVER_MODES = ['auto', 'online', 'local']

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** Fusionne les réglages enregistrés sur les valeurs par défaut (clés inconnues ignorées, types vérifiés). */
function merge(defaults, saved) {
  const out = {}
  for (const [key, def] of Object.entries(defaults)) {
    const value = isObject(saved) ? saved[key] : undefined
    if (isObject(def)) out[key] = merge(def, value)
    else if (value !== undefined && typeof value === typeof def) out[key] = value
    else out[key] = def
  }
  return out
}

function normalize(settings) {
  const s = merge(DEFAULTS, settings)
  if (!SERVER_MODES.includes(s.serverMode)) s.serverMode = 'auto'
  s.port = clampInt(s.port, 1024, 65535, DEFAULTS.port)
  s.localServer.mariadbPort = clampInt(s.localServer.mariadbPort, 1024, 65535, DEFAULTS.localServer.mariadbPort)
  s.localServer.phpPort = clampInt(s.localServer.phpPort, 1024, 65535, DEFAULTS.localServer.phpPort)
  s.localServer.syncIntervalMinutes = clampInt(s.localServer.syncIntervalMinutes, 5, 24 * 60, 30)
  s.onlineUrl = String(s.onlineUrl).trim().replace(/\/+$/, '').replace(/\/api$/, '') || DEFAULTS.onlineUrl
  if (!/^https?:\/\//.test(s.onlineUrl)) s.onlineUrl = DEFAULTS.onlineUrl
  return s
}

function clampInt(v, min, max, fallback) {
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback
}

class SettingsStore {
  /**
   * @param {string} dir dossier des données de l'application
   * @param {{ isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string } | null} crypto
   */
  constructor(dir, crypto = null) {
    this.file = path.join(dir, 'settings.json')
    this.secretsFile = path.join(dir, 'secrets.bin')
    this.crypto = crypto
    this.listeners = new Set()
    this.data = normalize(readJson(this.file))
  }

  get() {
    return structuredClone(this.data)
  }

  /** Enregistre des réglages (partiels) et prévient les modules concernés. */
  update(partial) {
    const before = this.data
    this.data = normalize(deepAssign(structuredClone(before), partial))
    writeFileAtomic(this.file, JSON.stringify(this.data, null, 2))
    for (const fn of this.listeners) fn(this.get(), before)
    return this.get()
  }

  onChange(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  // --- Secrets : jeton de synchronisation, APP_KEY du serveur principal ---

  getSecret(name) {
    return this.#readSecrets()[name] ?? null
  }

  setSecret(name, value) {
    const secrets = this.#readSecrets()
    if (value === null || value === undefined || value === '') delete secrets[name]
    else secrets[name] = String(value)
    const json = JSON.stringify(secrets)
    const bytes = this.crypto?.isEncryptionAvailable() ? this.crypto.encryptString(json) : Buffer.from('plain:' + json)
    writeFileAtomic(this.secretsFile, bytes)
  }

  hasSecret(name) {
    return this.getSecret(name) !== null
  }

  #readSecrets() {
    let bytes
    try {
      bytes = fs.readFileSync(this.secretsFile)
    } catch {
      return {}
    }
    try {
      if (bytes.subarray(0, 6).toString() === 'plain:') return JSON.parse(bytes.subarray(6).toString())
      return JSON.parse(this.crypto.decryptString(bytes))
    } catch {
      return {}
    }
  }
}

function deepAssign(target, source) {
  if (!isObject(source)) return target
  for (const [k, v] of Object.entries(source)) {
    if (isObject(v) && isObject(target[k])) deepAssign(target[k], v)
    else target[k] = v
  }
  return target
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, content, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

module.exports = { SettingsStore, DEFAULTS, normalize, writeFileAtomic }
