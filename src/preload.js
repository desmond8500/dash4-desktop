'use strict'
// Pont entre l'interface web de Dash4 et l'application de bureau (fenêtre principale et fenêtres ouvertes).

const { contextBridge, ipcRenderer, webFrame } = require('electron')

const statusListeners = new Set()
ipcRenderer.on('dash4:status', (_e, status) => statusListeners.forEach((fn) => fn(status)))

const config = ipcRenderer.sendSync('dash4:config')

contextBridge.exposeInMainWorld('dash4Desktop', {
  version: config.version,
  notificationsEnabled: () => ipcRenderer.sendSync('dash4:config').notifications,
  notify: (n) => ipcRenderer.send('dash4:notify', { title: String(n?.title ?? 'Dash4'), body: String(n?.body ?? '') }),
  setBadge: (count) => ipcRenderer.send('dash4:badge', Number(count) || 0),
  onStatus: (fn) => {
    if (typeof fn === 'function') statusListeners.add(fn)
  },
  printPage: () => ipcRenderer.invoke('dash4:print-page'),
  printFile: (bytes, mime) => ipcRenderer.invoke('dash4:print-file', bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), String(mime || '')),
  openSettings: () => ipcRenderer.send('dash4:open-settings'),
})

// Impression : window.print() et cadres cachés passent par l'application (dialogue ou impression directe)
webFrame.executeJavaScript(config.printHook).catch(() => {})
