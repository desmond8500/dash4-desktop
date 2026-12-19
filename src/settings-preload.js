'use strict'
const { contextBridge, ipcRenderer } = require('electron')

const listeners = new Set()
ipcRenderer.on('dash4:status', (_e, s) => listeners.forEach((fn) => fn(s)))

contextBridge.exposeInMainWorld('settingsApi', {
  get: () => ipcRenderer.invoke('settings:get'),
  save: (partial) => ipcRenderer.invoke('settings:save', partial),
  status: () => ipcRenderer.invoke('settings:status'),
  onStatus: (fn) => {
    listeners.add(fn)
  },
  login: (email, password) => ipcRenderer.invoke('settings:login', email, password),
  logout: () => ipcRenderer.invoke('settings:logout'),
  setAppKey: (key) => ipcRenderer.invoke('settings:app-key', key),
  syncNow: () => ipcRenderer.invoke('settings:sync-now'),
  restartLocal: () => ipcRenderer.invoke('settings:restart-local'),
  printers: () => ipcRenderer.invoke('settings:printers'),
  checkUpdates: () => ipcRenderer.invoke('settings:check-updates'),
  openLog: () => ipcRenderer.invoke('settings:open-log'),
  openDashboard: () => ipcRenderer.invoke('settings:open-dashboard'),
  openSettings: () => ipcRenderer.invoke('settings:open-settings'),
  dashboard: () => ipcRenderer.invoke('dashboard:data'),
  openDataDir: () => ipcRenderer.invoke('dashboard:open-data-dir'),
})
