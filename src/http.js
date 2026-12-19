'use strict'
// Requêtes HTTP(S) sans dépendance : JSON, téléchargement vers un fichier (redirections suivies).

const http = require('node:http')
const https = require('node:https')
const fs = require('node:fs')

function client(url) {
  return url.startsWith('https:') ? https : http
}

/**
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, body?: any, timeout?: number }} [opts]
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, json: any, text: string }>}
 */
function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const body = opts.body === undefined ? null : Buffer.from(JSON.stringify(opts.body))
    const headers = { Accept: 'application/json', 'User-Agent': 'Dash4Desktop', ...(opts.headers || {}) }
    if (body) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = String(body.length)
    }
    const req = client(url).request(url, { method: opts.method || 'GET', headers, timeout: opts.timeout ?? 15000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try {
          json = text ? JSON.parse(text) : null
        } catch {
          json = null
        }
        resolve({ status: res.statusCode || 0, headers: res.headers, json, text })
      })
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('Délai dépassé')))
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

/**
 * Télécharge `url` dans `dest` (fichier temporaire puis renommé). Suit jusqu'à 5 redirections.
 * @param {(done: number, total: number) => void} [onProgress]
 */
function download(url, dest, { headers = {}, timeout = 60000, onProgress, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const req = client(url).get(url, { headers: { 'User-Agent': 'Dash4Desktop', ...headers }, timeout }, (res) => {
      const status = res.statusCode || 0
      if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
        res.resume()
        const next = new URL(res.headers.location, url).toString()
        // Les en-têtes d'authentification ne suivent pas une redirection vers un autre hôte
        const sameHost = new URL(next).host === new URL(url).host
        download(next, dest, { headers: sameHost ? headers : {}, timeout, onProgress, redirects: redirects - 1 }).then(resolve, reject)
        return
      }
      if (status !== 200) {
        res.resume()
        reject(Object.assign(new Error(`Téléchargement impossible (HTTP ${status}) : ${url}`), { status }))
        return
      }
      const total = Number(res.headers['content-length'] || 0)
      let done = 0
      const tmp = dest + '.part'
      const out = fs.createWriteStream(tmp)
      res.on('data', (c) => {
        done += c.length
        onProgress?.(done, total)
      })
      res.pipe(out)
      out.on('finish', () => {
        out.close(() => {
          if (total && done !== total) {
            fs.rmSync(tmp, { force: true })
            reject(new Error('Téléchargement incomplet : ' + url))
            return
          }
          fs.renameSync(tmp, dest)
          resolve({ size: done, headers: res.headers })
        })
      })
      const fail = (e) => {
        out.destroy()
        fs.rmSync(tmp, { force: true })
        reject(e)
      }
      out.on('error', fail)
      res.on('error', fail)
    })
    req.on('timeout', () => req.destroy(new Error('Délai dépassé : ' + url)))
    req.on('error', reject)
  })
}

module.exports = { request, download }
