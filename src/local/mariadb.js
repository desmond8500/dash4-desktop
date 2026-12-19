'use strict'
// Instance MariaDB propre à Dash4 Desktop : données dans le dossier de l'application, écoute seulement
// sur 127.0.0.1 (port 3307 par défaut, pour ne pas gêner un MariaDB déjà installé).

const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const zlib = require('node:zlib')
const { spawn, execFile } = require('node:child_process')
const { pipeline } = require('node:stream/promises')
const { mariadbBinaries } = require('./components')

const WIN = process.platform === 'win32'

class MariaDB {
  /**
   * @param {{ basedir: string, datadir: string, port: number, log: (line: string) => void }} opts
   */
  constructor({ basedir, datadir, port, log = () => {} }) {
    const bins = mariadbBinaries(basedir)
    if (!bins) throw new Error(`MariaDB introuvable dans ${basedir}.`)
    Object.assign(this, bins)
    this.basedir = basedir
    this.datadir = datadir
    this.port = port
    this.log = log
    this.proc = null
  }

  get socket() {
    return path.join(this.datadir, 'mysqld.sock')
  }

  /** Crée le dossier des données au premier lancement. */
  async init() {
    if (fs.existsSync(path.join(this.datadir, 'mysql'))) return
    fs.mkdirSync(this.datadir, { recursive: true })
    const args = WIN
      ? [`--datadir=${this.datadir}`]
      : ['--no-defaults', `--basedir=${this.basedir}`, `--datadir=${this.datadir}`, '--auth-root-authentication-method=normal', '--skip-test-db', ...asRoot()]
    await execAsync(this.installDb, args, { cwd: this.basedir })
  }

  async start() {
    if (this.proc) return
    await this.init()
    const args = [
      '--no-defaults',
      `--basedir=${this.basedir}`,
      `--datadir=${this.datadir}`,
      `--port=${this.port}`,
      '--bind-address=127.0.0.1',
      '--character-set-server=utf8mb4',
      '--collation-server=utf8mb4_unicode_ci',
      '--max-allowed-packet=256M',
      '--innodb-buffer-pool-size=256M',
      '--skip-log-bin',
    ]
    if (!WIN) args.push(`--socket=${this.socket}`, ...asRoot())
    const proc = spawn(this.server, args, { cwd: this.basedir, windowsHide: true })
    this.proc = proc
    proc.stdout.on('data', (d) => this.log(String(d)))
    proc.stderr.on('data', (d) => this.log(String(d)))
    proc.on('exit', (code) => {
      this.log(`mariadbd arrêté (code ${code})`)
      if (this.proc === proc) this.proc = null
    })
    await this.waitReady()
  }

  async waitReady(timeoutMs = 60000) {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      if (!this.proc) throw new Error('MariaDB s\'est arrêté au démarrage (voir le journal).')
      if (await portOpen(this.port)) {
        try {
          await this.query('SELECT 1')
          return
        } catch {
          // pas encore prêt
        }
      }
      await sleep(500)
    }
    throw new Error('MariaDB ne répond pas.')
  }

  clientArgs(database) {
    const args = ['--no-defaults', '-h', '127.0.0.1', '-P', String(this.port), '-u', 'root', '--default-character-set=utf8mb4']
    if (database) args.push(database)
    return args
  }

  query(sql, database) {
    return execAsync(this.client, [...this.clientArgs(database), '-N', '-B', '-e', sql])
  }

  /** Rejoue une sauvegarde SQL compressée (gzip) dans `database`. */
  async importGz(file, database) {
    const child = spawn(this.client, [...this.clientArgs(database), '--max-allowed-packet=256M'], { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (d) => (stderr += d))
    const exited = new Promise((resolve) => child.on('close', resolve))
    try {
      await pipeline(fs.createReadStream(file), zlib.createGunzip(), child.stdin)
    } catch (e) {
      child.kill()
      throw new Error('Import de la base interrompu : ' + (stderr.trim() || e.message))
    }
    const code = await exited
    if (code !== 0) throw new Error('Import de la base refusé : ' + stderr.trim().slice(0, 500))
  }

  async stop() {
    const proc = this.proc
    if (!proc) return
    try {
      await this.query('SHUTDOWN')
    } catch {
      // déjà arrêté ou ne répond plus
    }
    const stopped = await Promise.race([new Promise((r) => proc.once('exit', () => r(true))), sleep(15000).then(() => false)])
    if (!stopped) proc.kill()
    this.proc = null
  }
}

function execAsync(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).toString().trim().slice(0, 800)))
      else resolve(stdout.toString())
    })
  })
}

function portOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect({ port, host })
    s.setTimeout(1000)
    s.once('connect', () => {
      s.destroy()
      resolve(true)
    })
    s.once('error', () => resolve(false))
    s.once('timeout', () => {
      s.destroy()
      resolve(false)
    })
  })
}

/** mariadbd refuse de tourner en root sans le dire (cas d'un serveur, pas d'un poste de bureau). */
function asRoot() {
  return process.getuid?.() === 0 ? ['--user=root'] : []
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

module.exports = { MariaDB, portOpen, execAsync, sleep }
