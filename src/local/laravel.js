'use strict'
// API Dash4 (Laravel) en local : copie du code livré avec l'application dans le dossier des données,
// fichier .env du serveur de secours (consultation seule, e-mails non envoyés), serveur PHP intégré.

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { execAsync, portOpen, sleep } = require('./mariadb')
const { request } = require('../http')

const STAMP = '.dash4-build'
const NOISE = /(Accepted|Closing|Closed without sending|Failed to poll event|Development Server .* started|\[[23]\d\d\]: )/
const STORAGE_DIRS = ['app/private', 'app/public', 'framework/cache/data', 'framework/sessions', 'framework/views', 'logs']

/** Contenu du .env du serveur local (fonction pure, testée). */
function buildEnv({ appKey, appUrl, dbPort, database }) {
  const env = {
    APP_NAME: 'Dash4',
    APP_ENV: 'production',
    APP_DEBUG: 'false',
    APP_KEY: appKey,
    APP_URL: appUrl,
    APP_LOCALE: 'fr',
    LOG_CHANNEL: 'single',
    LOG_LEVEL: 'warning',
    DB_CONNECTION: 'mariadb',
    DB_HOST: '127.0.0.1',
    DB_PORT: String(dbPort),
    DB_DATABASE: database,
    DB_USERNAME: 'root',
    DB_PASSWORD: '',
    CACHE_STORE: 'file',
    SESSION_DRIVER: 'file',
    QUEUE_CONNECTION: 'sync',
    // Rien ne part du serveur de secours : e-mails écrits dans le journal
    MAIL_MAILER: 'log',
    DASH4_READ_ONLY: 'true',
    BRAND_HUB_ACCESS: '',
  }
  return Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join('\n') + '\n'
}

function quote(v) {
  const s = String(v ?? '')
  return /^[A-Za-z0-9_:/.+\-=]*$/.test(s) ? s : `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Copie `src` dans `dest` sans toucher au dossier storage ni au .env de la destination. */
function syncCode(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(dest)) {
    if (entry === 'storage' || entry === '.env') continue
    fs.rmSync(path.join(dest, entry), { recursive: true, force: true })
  }
  for (const entry of fs.readdirSync(src)) {
    if (entry === 'storage' || entry === '.env') continue
    fs.cpSync(path.join(src, entry), path.join(dest, entry), { recursive: true })
  }
  for (const d of STORAGE_DIRS) fs.mkdirSync(path.join(dest, 'storage', d), { recursive: true })
  fs.mkdirSync(path.join(dest, 'bootstrap', 'cache'), { recursive: true })
}

class Laravel {
  /**
   * @param {{ source: string, dir: string, php: string, phpIni: string, port: number, log: (s: string) => void }} opts
   */
  constructor({ source, dir, php, phpIni, port, log = () => {} }) {
    Object.assign(this, { source, dir, php, phpIni, port, log })
    this.proc = null
  }

  get publicStorage() {
    return path.join(this.dir, 'storage', 'app', 'public')
  }

  get url() {
    return `http://127.0.0.1:${this.port}`
  }

  /** Met le code à jour quand l'application a été mise à jour. */
  installCode() {
    const build = readStamp(this.source)
    if (!build) throw new Error('Code de l\'API absent de cette installation de Dash4 Desktop.')
    if (readStamp(this.dir) === build && fs.existsSync(path.join(this.dir, 'artisan'))) return false
    this.log(`Installation de l'API ${build}`)
    syncCode(this.source, this.dir)
    return true
  }

  writeEnv(values) {
    fs.writeFileSync(path.join(this.dir, '.env'), buildEnv(values), { mode: 0o600 })
  }

  artisan(args, extraEnv = {}) {
    return execAsync(this.php, ['-c', this.phpIni, 'artisan', ...args, '--no-interaction'], {
      cwd: this.dir,
      env: { ...process.env, ...extraEnv },
      timeout: 10 * 60 * 1000,
    })
  }

  async start() {
    if (this.proc) return
    await this.artisan(['config:clear']).catch(() => {})
    const router = path.join(this.dir, 'vendor', 'laravel', 'framework', 'src', 'Illuminate', 'Foundation', 'resources', 'server.php')
    // Comme `php artisan serve` : le routeur de Laravel s'exécute depuis public/
    const proc = spawn(this.php, ['-c', this.phpIni, '-S', `127.0.0.1:${this.port}`, router], {
      cwd: path.join(this.dir, 'public'),
      windowsHide: true,
      // Plusieurs requêtes à la fois (pas pris en charge par PHP sous Windows)
      env: process.platform === 'win32' ? process.env : { ...process.env, PHP_CLI_SERVER_WORKERS: '4' },
    })
    this.proc = proc
    proc.stderr.on('data', (d) => {
      // Journal du serveur intégré sans le bruit (connexions, démarrage des processus, réponses 2xx/3xx)
      const lines = String(d).split('\n').filter((l) => l.trim() && !NOISE.test(l))
      if (lines.length) this.log(lines.join('\n'))
    })
    proc.on('exit', (code) => {
      this.log(`Serveur PHP arrêté (code ${code})`)
      if (this.proc === proc) this.proc = null
    })
    const end = Date.now() + 30000
    while (Date.now() < end) {
      if (!this.proc) throw new Error('Le serveur PHP s\'est arrêté au démarrage (voir le journal).')
      if (await portOpen(this.port)) {
        const res = await request(`${this.url}/api/v1/health`, { timeout: 5000 }).catch(() => null)
        if (res?.status === 200) return
      }
      await sleep(400)
    }
    throw new Error('L\'API locale ne répond pas.')
  }

  async stop() {
    const proc = this.proc
    if (!proc) return
    proc.kill()
    await Promise.race([new Promise((r) => proc.once('exit', r)), sleep(5000)])
    this.proc = null
  }

  async restart() {
    await this.stop()
    await this.start()
  }
}

function readStamp(dir) {
  try {
    return fs.readFileSync(path.join(dir, STAMP), 'utf8').trim()
  } catch {
    return null
  }
}

module.exports = { Laravel, buildEnv, syncCode, STAMP }
