'use strict'
// Impression depuis Dash4 Desktop. « Impression directe » : sans fenêtre de dialogue, sur l'imprimante
// choisie dans les réglages (ou celle par défaut du système).

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { BrowserWindow } = require('electron')

const EXT = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }

/** Imprime la page (ou la fenêtre) qui a appelé window.print(). */
function printContents(webContents, { direct, printer }) {
  return new Promise((resolve) => {
    webContents.print({ silent: direct, deviceName: direct && printer ? printer : undefined, printBackground: true }, (ok, reason) => resolve({ ok, reason }))
  })
}

function tempFile(bytes, mime) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash4-print-'))
  const file = path.join(dir, 'document' + (EXT[mime] || '.bin'))
  fs.writeFileSync(file, Buffer.from(bytes))
  setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 10 * 60000).unref()
  return file
}

/** Imprime un fichier (PDF ou image) reçu de l'interface. */
async function printFile(bytes, mime, { direct, printer }) {
  const file = tempFile(bytes, mime)
  const isPdf = mime === 'application/pdf'

  if (direct && isPdf) {
    if (process.platform === 'win32') {
      const { print } = require('pdf-to-printer')
      await print(file, printer ? { printer } : {})
      return { ok: true }
    }
    // Linux : CUPS imprime les PDF directement
    await new Promise((resolve, reject) => execFile('lp', [...(printer ? ['-d', printer] : []), file], (err) => (err ? reject(err) : resolve())))
    return { ok: true }
  }

  if (isPdf) {
    // Visionneuse PDF avec son bouton d'impression
    const win = new BrowserWindow({ width: 1000, height: 800, title: 'Impression — Dash4', autoHideMenuBar: true })
    await win.loadFile(file)
    return { ok: true }
  }

  // Image : page qui la met à la largeur de la feuille
  const html = `<!doctype html><meta charset="utf-8"><style>@page{margin:10mm}html,body{margin:0}img{display:block;max-width:100%;max-height:100vh;margin:0 auto;object-fit:contain}</style><img src="${pathToFileUrl(file)}">`
  const win = new BrowserWindow({ show: false })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  const result = await printContents(win.webContents, { direct, printer })
  win.destroy()
  return result
}

function pathToFileUrl(file) {
  return require('node:url').pathToFileURL(file).toString()
}

/**
 * Script exécuté dans la page (monde principal) : window.print() et l'impression d'un cadre caché
 * (PDF ou image de dash4-web, src/utils/printing.ts) passent par Dash4 Desktop.
 */
const PRINT_HOOK = `(() => {
  if (window.__dash4PrintHook || !window.dash4Desktop) return
  window.__dash4PrintHook = true
  const api = window.dash4Desktop
  window.print = () => api.printPage()
  const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')
  const printFrame = async (frame) => {
    let src = frame.getAttribute('src')
    if (!src && frame.srcdoc) {
      const img = frame.contentDocument && frame.contentDocument.querySelector('img')
      src = img && img.getAttribute('src')
    }
    if (!src) return api.printPage()
    try {
      const blob = await (await fetch(src)).blob()
      api.printFile(new Uint8Array(await blob.arrayBuffer()), blob.type || 'application/pdf')
    } catch (e) {
      api.printPage()
    }
  }
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
    configurable: true,
    get() {
      const w = desc.get.call(this)
      if (w && !w.__dash4Print) {
        const frame = this
        try {
          w.print = () => printFrame(frame)
          w.__dash4Print = true
        } catch (e) { /* cadre d'une autre origine */ }
      }
      return w
    },
  })
})()`

module.exports = { printContents, printFile, PRINT_HOOK }
