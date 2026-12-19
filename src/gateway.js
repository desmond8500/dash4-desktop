'use strict'
// Passerelle HTTP du poste : sert le front dash4-web (construit avec VITE_API_URL=/api) et transmet /api
// au serveur principal ou au serveur local, selon la cible choisie par le moniteur. Les autres postes
// du bureau peuvent l'utiliser avec un navigateur (http://<ip du poste>:<port>).

const http = require('node:http')
const https = require('node:https')
const fs = require('node:fs')
const path = require('node:path')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
}

const CLIENT_TAG = '<script src="/__desktop/client.js" defer></script>'
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']

/** Chemin sûr sous `root`, ou null (pas de « .. », pas de chemin absolu). */
function safeJoin(root, urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const full = path.resolve(root, '.' + path.posix.normalize('/' + decoded))
  const base = path.resolve(root)
  return full === base || full.startsWith(base + path.sep) ? full : null
}

function injectClient(html) {
  return html.includes(CLIENT_TAG) ? html : html.replace(/<\/head>/i, `  ${CLIENT_TAG}\n</head>`)
}

/**
 * @param {{
 *   webDir: string,
 *   clientScript: string,
 *   getTarget: () => 'online'|'local',
 *   getSettings: () => any,
 *   isLocalReady: () => boolean,
 *   localApiUrl: () => string,
 *   localPublicDir: () => string,
 *   status: () => any,
 *   onUpstreamError?: (target: string, err: Error) => void,
 *   onRequest?: (info: { kind: 'api'|'storage'|'web', target: string, ip: string, status: number, ms: number }) => void,
 * }} deps
 */
function createGateway(deps) {
  let indexCache = null

  const readIndex = () => {
    const file = path.join(deps.webDir, 'index.html')
    const stat = fs.statSync(file)
    if (!indexCache || indexCache.mtime !== stat.mtimeMs) {
      indexCache = { mtime: stat.mtimeMs, html: injectClient(fs.readFileSync(file, 'utf8')) }
    }
    return indexCache.html
  }

  const sendJson = (res, status, body, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra })
    res.end(JSON.stringify(body))
  }

  const sendFile = (req, res, file, cache) => {
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
    const stat = fs.statSync(file)
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
    })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file).pipe(res)
  }

  const proxy = (req, res, base, target) => {
    const url = new URL(req.url, base)
    const lib = url.protocol === 'https:' ? https : http
    const headers = { ...req.headers }
    for (const h of HOP_BY_HOP) delete headers[h]
    delete headers.origin // même origine pour l'API : pas de contrôle CORS côté passerelle
    headers.host = url.host
    headers['x-forwarded-for'] = req.socket.remoteAddress || ''
    const upstream = lib.request(url, { method: req.method, headers, timeout: 120000 }, (up) => {
      const out = { ...up.headers }
      for (const h of HOP_BY_HOP) delete out[h]
      out['x-dash4-target'] = target
      res.writeHead(up.statusCode || 502, out)
      up.pipe(res)
    })
    upstream.on('timeout', () => upstream.destroy(new Error('Délai dépassé')))
    upstream.on('error', (err) => {
      deps.onUpstreamError?.(target, err)
      if (res.headersSent) return res.destroy()
      const message = target === 'online'
        ? 'Serveur principal injoignable. Dash4 passera sur le serveur local du bureau dès qu\'il sera prêt.'
        : 'Serveur local indisponible pour le moment.'
      sendJson(res, 502, { message })
    })
    req.pipe(upstream)
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://gateway')
    const p = url.pathname
    if (deps.onRequest && !p.startsWith('/__desktop/')) {
      const started = Date.now()
      const kind = p === '/api' || p.startsWith('/api/') ? 'api' : p.startsWith('/storage/') ? 'storage' : 'web'
      const target = deps.getTarget()
      res.once('finish', () => deps.onRequest({ kind, target, ip: req.socket.remoteAddress, status: res.statusCode, ms: Date.now() - started }))
    }

    if (p === '/__desktop/status') return sendJson(res, 200, deps.status())
    if (p === '/__desktop/client.js') {
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache' })
      return res.end(fs.readFileSync(deps.clientScript))
    }

    const target = deps.getTarget()
    if (p === '/api' || p.startsWith('/api/')) {
      if (target === 'local') {
        if (!deps.isLocalReady()) {
          return sendJson(res, 503, { message: 'Serveur principal injoignable et serveur local pas encore prêt.' }, { 'X-Dash4-Mode': 'local' })
        }
        return proxy(req, res, deps.localApiUrl(), 'local')
      }
      return proxy(req, res, deps.getSettings().onlineUrl, 'online')
    }

    if (p.startsWith('/storage/')) {
      if (target === 'local') {
        const file = safeJoin(deps.localPublicDir(), p.slice('/storage/'.length))
        if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return sendFile(req, res, file, 'no-cache')
        return sendJson(res, 404, { message: 'Fichier introuvable.' })
      }
      return proxy(req, res, deps.getSettings().onlineUrl, 'online')
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { message: 'Méthode non autorisée.' })

    const file = p === '/' ? null : safeJoin(deps.webDir, p)
    if (file && fs.existsSync(file) && fs.statSync(file).isFile() && path.basename(file) !== 'index.html') {
      const immutable = p.startsWith('/assets/')
      return sendFile(req, res, file, immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
    }
    // Application monopage : toutes les routes renvoient index.html (avec le script du poste)
    try {
      const html = readIndex()
      res.writeHead(200, {
        'Content-Type': MIME['.html'],
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      })
      res.end(req.method === 'HEAD' ? undefined : html)
    } catch {
      sendJson(res, 500, { message: 'Interface web absente de cette installation.' })
    }
  })

  return server
}

module.exports = { createGateway, safeJoin, injectClient, CLIENT_TAG }
