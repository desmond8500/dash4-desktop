'use strict'
// Composants du serveur local : PHP 8.4 et MariaDB 11.8, téléchargés au premier lancement dans le dossier
// de l'application (pas besoin des droits administrateur), ou déjà installés sur le poste.

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { request, download } = require('../http')

const run = promisify(execFile)
const WIN = process.platform === 'win32'
const EXE = WIN ? '.exe' : ''

const PHP_WINDOWS_URL = 'https://windows.php.net/downloads/releases/latest/php-8.4-nts-Win32-vs17-x64-latest.zip'
const PHP_LINUX_INDEX = 'https://dl.static-php.dev/static-php-cli/bulk/'
const MARIADB_API = 'https://downloads.mariadb.org/rest-api/mariadb/11.8/latest/'

/** Extensions PHP utilisées par l'API (php.ini de Windows ; la version Linux les contient déjà). */
const PHP_EXTENSIONS = ['curl', 'fileinfo', 'gd', 'intl', 'mbstring', 'exif', 'openssl', 'pdo_mysql', 'mysqli', 'sodium', 'zip', 'bcmath']

/** Version de PHP la plus récente (8.4.x) dans la liste de static-php.dev. */
function pickStaticPhp(indexHtml, arch = 'x86_64') {
  const re = new RegExp(`php-(8\\.4\\.(\\d+))-cli-linux-${arch}\\.tar\\.gz`, 'g')
  let best = null
  for (const m of indexHtml.matchAll(re)) {
    if (!best || Number(m[2]) > best.patch) best = { file: m[0], version: m[1], patch: Number(m[2]) }
  }
  return best ? { file: best.file, version: best.version } : null
}

/** Archive de MariaDB pour ce système dans la réponse de l'API de mariadb.org. */
function pickMariadb(apiJson, platform = process.platform) {
  const pattern = platform === 'win32'
    ? /^mariadb-(\d+\.\d+\.\d+)-winx64\.zip$/
    : /^mariadb-(\d+\.\d+\.\d+)-linux-systemd-x86_64\.tar\.gz$/
  const files = []
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') {
      if (typeof v.file_name === 'string' && pattern.test(v.file_name)) files.push(v)
      Object.values(v).forEach(walk)
    }
  }
  walk(apiJson)
  if (!files.length) return null
  const version = (f) => f.file_name.match(pattern)[1].split('.').map(Number)
  files.sort((a, b) => {
    const va = version(a)
    const vb = version(b)
    return vb[0] - va[0] || vb[1] - va[1] || vb[2] - va[2]
  })
  const f = files[0]
  const url = f.file_download_url || `https://archive.mariadb.org/mariadb-${version(f).join('.')}/${platform === 'win32' ? 'winx64-packages' : 'bintar-linux-systemd-x86_64'}/${f.file_name}`
  return { url, file: f.file_name, version: version(f).join('.'), sha256: f.checksum?.sha256sum || null }
}

/** Dossier qui contient `relative` (ex. bin/mariadbd), en cherchant sous `root` sur deux niveaux. */
function findRoot(root, relative) {
  if (fs.existsSync(path.join(root, relative))) return root
  for (const a of safeReaddir(root)) {
    const d1 = path.join(root, a)
    if (fs.existsSync(path.join(d1, relative))) return d1
    for (const b of safeReaddir(d1)) {
      const d2 = path.join(d1, b)
      if (fs.existsSync(path.join(d2, relative))) return d2
    }
  }
  return null
}

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isDirectory())
  } catch {
    return []
  }
}

async function sha256(file) {
  const hash = crypto.createHash('sha256')
  await new Promise((resolve, reject) => fs.createReadStream(file).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject))
  return hash.digest('hex')
}

/** Décompresse avec `tar` (présent sous Linux et sous Windows 10 et suivants, qui lit aussi les .zip). */
async function extract(archive, dest) {
  fs.rmSync(dest, { recursive: true, force: true })
  fs.mkdirSync(dest, { recursive: true })
  await run(WIN ? 'tar.exe' : 'tar', ['-xf', archive, '-C', dest], { maxBuffer: 16 * 1024 * 1024 })
}

class Components {
  /**
   * @param {string} dir dossier des composants (dans les données de l'application)
   * @param {() => any} getSettings
   * @param {(msg: string, progress?: number) => void} report
   */
  constructor(dir, getSettings, report = () => {}) {
    this.dir = dir
    this.getSettings = getSettings
    this.report = report
  }

  // ---------- PHP ----------

  /** Chemin de php à utiliser, en l'installant si besoin. */
  async ensurePhp() {
    const configured = this.getSettings().components.phpBinary
    if (configured) {
      await this.#checkPhp(configured)
      return configured
    }
    const installed = this.#installedPhp()
    if (installed) return installed
    if (!WIN) {
      const system = await this.#systemPhp()
      if (system) return system
    }
    const url = this.getSettings().components.phpUrl || (WIN ? PHP_WINDOWS_URL : await this.#staticPhpUrl())
    const dest = path.join(this.dir, 'php')
    const archive = path.join(this.dir, WIN ? 'php.zip' : 'php.tar.gz')
    fs.mkdirSync(this.dir, { recursive: true })
    this.report('Téléchargement de PHP…', 0)
    await download(url, archive, { timeout: 120000, onProgress: (d, t) => t && this.report('Téléchargement de PHP…', d / t) })
    this.report('Installation de PHP…')
    await extract(archive, dest)
    fs.rmSync(archive, { force: true })
    const php = this.#installedPhp()
    if (!php) throw new Error('PHP téléchargé mais introuvable dans l\'archive.')
    if (!WIN) fs.chmodSync(php, 0o755)
    await this.#checkPhp(php)
    return php
  }

  /** php.ini du serveur local (extensions sous Windows, limites). */
  phpIni(phpBinary) {
    const lines = ['memory_limit = 512M', 'max_execution_time = 300', 'upload_max_filesize = 64M', 'post_max_size = 64M', 'date.timezone = Africa/Dakar', 'display_errors = Off']
    if (WIN) {
      lines.push(`extension_dir = "${path.join(path.dirname(phpBinary), 'ext').replace(/\\/g, '/')}"`)
      for (const ext of PHP_EXTENSIONS) lines.push(`extension=${ext}`)
      lines.push('opcache.enable_cli = 1', 'zend_extension=opcache')
    }
    const file = path.join(this.dir, 'php.ini')
    fs.mkdirSync(this.dir, { recursive: true })
    fs.writeFileSync(file, lines.join('\n') + '\n')
    return file
  }

  #installedPhp() {
    const root = findRoot(path.join(this.dir, 'php'), 'php' + EXE)
    return root ? path.join(root, 'php' + EXE) : null
  }

  async #systemPhp() {
    for (const candidate of ['php8.4', 'php']) {
      try {
        await this.#checkPhp(candidate)
        return candidate
      } catch {
        // essayer le suivant
      }
    }
    return null
  }

  async #checkPhp(php) {
    const ini = this.phpIni(php)
    const { stdout } = await run(php, ['-c', ini, '-r', 'echo PHP_VERSION, "|", extension_loaded("pdo_mysql") ? 1 : 0, "|", extension_loaded("mbstring") ? 1 : 0;'])
    const [version, pdo, mb] = stdout.trim().split('|')
    const [major, minor] = version.split('.').map(Number)
    if (major < 8 || (major === 8 && minor < 4)) throw new Error(`PHP ${version} trop ancien : 8.4 au moins est nécessaire.`)
    if (pdo !== '1' || mb !== '1') throw new Error(`PHP ${version} sans les extensions pdo_mysql et mbstring.`)
    return version
  }

  async #staticPhpUrl() {
    const res = await request(PHP_LINUX_INDEX, { headers: { Accept: 'text/html' }, timeout: 20000 }).catch(() => null)
    const pick = res?.status === 200 ? pickStaticPhp(res.text, process.arch === 'arm64' ? 'aarch64' : 'x86_64') : null
    if (!pick) {
      throw new Error('PHP 8.4 introuvable (static-php.dev injoignable ?). Installez PHP 8.4 (paquets php8.4-cli, php8.4-mysql, php8.4-mbstring…) ou indiquez son chemin dans les réglages.')
    }
    return PHP_LINUX_INDEX + pick.file
  }

  // ---------- MariaDB ----------

  /** Dossier de MariaDB (contient bin/mariadbd), en l'installant si besoin. */
  async ensureMariadb() {
    const configured = this.getSettings().components.mariadbDir
    if (configured) {
      if (!mariadbBinaries(configured)) throw new Error(`MariaDB introuvable dans ${configured}.`)
      return configured
    }
    const installed = findRoot(path.join(this.dir, 'mariadb'), path.join('bin', 'mariadbd' + EXE))
    if (installed) return installed
    if (!WIN && mariadbBinaries('/usr')) return '/usr'

    let pick = null
    const custom = this.getSettings().components.mariadbUrl
    if (custom) pick = { url: custom, sha256: null }
    else {
      const res = await request(MARIADB_API, { timeout: 20000 }).catch(() => null)
      pick = res?.status === 200 ? pickMariadb(res.json) : null
      if (!pick) throw new Error('MariaDB 11.8 introuvable (mariadb.org injoignable ?). Réessayez, ou indiquez un dossier ou une adresse de téléchargement dans les réglages.')
    }
    fs.mkdirSync(this.dir, { recursive: true })
    const archive = path.join(this.dir, WIN ? 'mariadb.zip' : 'mariadb.tar.gz')
    this.report('Téléchargement de MariaDB…', 0)
    await download(pick.url, archive, { timeout: 120000, onProgress: (d, t) => t && this.report('Téléchargement de MariaDB…', d / t) })
    if (pick.sha256) {
      const sum = await sha256(archive)
      if (sum !== pick.sha256) {
        fs.rmSync(archive, { force: true })
        throw new Error('Archive de MariaDB abîmée (empreinte différente) : réessayez.')
      }
    }
    this.report('Installation de MariaDB…')
    await extract(archive, path.join(this.dir, 'mariadb'))
    fs.rmSync(archive, { force: true })
    const root = findRoot(path.join(this.dir, 'mariadb'), path.join('bin', 'mariadbd' + EXE))
    if (!root) throw new Error('MariaDB téléchargé mais introuvable dans l\'archive.')
    return root
  }
}

/** Binaires de MariaDB d'un dossier, ou null. */
function mariadbBinaries(basedir) {
  const bin = (n) => [path.join(basedir, 'bin', n + EXE), path.join(basedir, 'sbin', n + EXE), path.join(basedir, 'scripts', n)].find((p) => fs.existsSync(p))
  const server = bin('mariadbd')
  const client = bin('mariadb')
  const installDb = bin('mariadb-install-db')
  return server && client && installDb ? { server, client, installDb } : null
}

module.exports = { Components, pickStaticPhp, pickMariadb, findRoot, mariadbBinaries, PHP_EXTENSIONS }
