'use strict'
// Dash4 Desktop — processus principal.
// Fenêtre de l'ERP servie par une passerelle locale, bascule automatique sur le serveur local de secours
// pendant une coupure, notifications du système, impression directe, mises à jour automatiques.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, safeStorage, shell } = require('electron')
const { SettingsStore } = require('./settings')
const { ServerMonitor } = require('./monitor')
const { createGateway } = require('./gateway')
const { LocalServer, lanAddress } = require('./local/server')
const { login, logout } = require('./local/sync')
const { printContents, printFile, PRINT_HOOK } = require('./printing')
const { Updater } = require('./updater')
const { Stats } = require('./stats')

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

// Dossier des données sans espace : le script d'installation de MariaDB sous Linux ne les supporte pas
{
  const dataDir = path.join(app.getPath('appData'), 'dash4-desktop')
  const oldDir = path.join(app.getPath('appData'), 'Dash4 Desktop') // dossier de la 0.1.0
  try {
    if (fs.existsSync(oldDir) && !fs.existsSync(dataDir)) fs.renameSync(oldDir, dataDir)
  } catch {
    // on repart d'un dossier neuf
  }
  app.setPath('userData', dataDir)
}

const RESOURCES = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build')
const ASSETS = path.join(__dirname, 'assets')
const START_HIDDEN = process.argv.includes('--hidden')

let settings, monitor, localServer, updater, gateway, tray, stats
let mainWindow = null
let settingsWindow = null
let dashboardWindow = null
let quitting = false
let hiddenHintShown = false

// ---------------------------------------------------------------- état

function lanUrl() {
  const s = settings.get()
  const ip = lanAddress()
  return s.shareOnNetwork && ip ? `http://${ip}:${s.port}` : null
}

function status() {
  return {
    version: app.getVersion(),
    ...monitor.status(),
    serverMode: settings.get().serverMode,
    local: localServer.status(),
    update: updater?.state ?? null,
    lanUrl: lanUrl(),
  }
}

function broadcast() {
  const s = status()
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('dash4:status', s)
  }
  refreshTray(s)
}

function notify(title, body, onClick = showMain) {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body, icon: path.join(ASSETS, 'icon.png') })
  n.on('click', onClick)
  n.show()
}

// ---------------------------------------------------------------- passerelle

function startGateway() {
  return new Promise((resolve, reject) => {
    const s = settings.get()
    gateway = createGateway({
      webDir: path.join(RESOURCES, 'web'),
      clientScript: path.join(__dirname, 'client', 'desktop-client.js'),
      getTarget: () => monitor.target,
      getSettings: () => settings.get(),
      isLocalReady: () => localServer.isReady(),
      localApiUrl: () => localServer.apiUrl,
      localPublicDir: () => localServer.publicStorage,
      status,
      onRequest: (info) => stats.recordRequest(info),
      onUpstreamError: (target) => {
        if (target === 'online') void monitor.checkNow()
      },
    })
    gateway.once('error', (e) => {
      reject(e.code === 'EADDRINUSE' ? new Error(`Le port ${s.port} est déjà utilisé sur ce poste : changez-le dans les réglages.`) : e)
    })
    gateway.listen(s.port, s.shareOnNetwork ? '0.0.0.0' : '127.0.0.1', () => resolve())
  })
}

async function restartGateway() {
  const closing = new Promise((r) => (gateway ? gateway.close(() => r()) : r()))
  gateway?.closeAllConnections?.()
  await closing
  try {
    await startGateway()
    mainWindow?.loadURL(appUrl())
  } catch (e) {
    dialog.showErrorBox('Dash4 Desktop', e.message)
  }
}

function appUrl() {
  return `http://127.0.0.1:${settings.get().port}/`
}

// ---------------------------------------------------------------- fenêtres

function webPreferences() {
  return { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, nodeIntegration: false, spellcheck: true }
}

function sameOrigin(url) {
  try {
    const u = new URL(url)
    return u.origin === new URL(appUrl()).origin
  } catch {
    return false
  }
}

function attachHandlers(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || url.startsWith('blob:') || sameOrigin(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: path.join(ASSETS, 'icon.png'), webPreferences: webPreferences() } }
    }
    if (/^(https?|mailto|tel):/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('did-create-window', (child) => attachHandlers(child))
  win.webContents.on('will-navigate', (e, url) => {
    if (!sameOrigin(url) && !url.startsWith('blob:')) {
      e.preventDefault()
      if (/^https?:/.test(url)) void shell.openExternal(url)
    }
  })
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'Dash4',
    icon: path.join(ASSETS, 'icon.png'),
    backgroundColor: '#f3f1ec',
    show: false,
    webPreferences: webPreferences(),
  })
  attachHandlers(mainWindow)
  mainWindow.once('ready-to-show', () => {
    if (!START_HIDDEN) mainWindow.show()
  })
  mainWindow.on('close', (e) => {
    if (quitting) return
    // Le serveur local doit continuer : on garde l'application dans la zone de notification
    e.preventDefault()
    mainWindow.hide()
    if (!hiddenHintShown) {
      hiddenHintShown = true
      notify('Dash4 continue en arrière-plan', 'Le serveur local reste actif. Quittez depuis l\'icône de Dash4 dans la zone de notification.')
    }
  })
  void mainWindow.loadURL(appUrl())
}

function showMain() {
  if (!mainWindow || mainWindow.isDestroyed()) createMainWindow()
  mainWindow.show()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
}

function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show()
    settingsWindow.focus()
    return
  }
  settingsWindow = new BrowserWindow({
    width: 820,
    height: 860,
    title: 'Réglages — Dash4 Desktop',
    icon: path.join(ASSETS, 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#f3f1ec',
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, sandbox: true },
  })
  settingsWindow.on('closed', () => (settingsWindow = null))
  void settingsWindow.loadFile(path.join(__dirname, 'ui', 'settings.html'))
}

function openDashboard() {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    dashboardWindow.show()
    dashboardWindow.focus()
    return
  }
  dashboardWindow = new BrowserWindow({
    width: 1100,
    height: 900,
    title: 'Tableau de bord — Dash4 Desktop',
    icon: path.join(ASSETS, 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#f3f1ec',
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, sandbox: true },
  })
  dashboardWindow.on('closed', () => (dashboardWindow = null))
  void dashboardWindow.loadFile(path.join(__dirname, 'ui', 'dashboard.html'))
}

async function dashboardData() {
  return {
    status: status(),
    stats: stats.snapshot(),
    local: await localServer.details(),
    app: { version: app.getVersion(), electron: process.versions.electron, platform: `${os.platform()} ${os.arch()}`, uptimeMinutes: Math.round(process.uptime() / 60) },
  }
}

// ---------------------------------------------------------------- zone de notification et menus

const TARGET_LABEL = { online: 'Serveur principal', local: 'Serveur local — consultation seule' }

function refreshTray(s = status()) {
  if (!tray) return
  tray.setToolTip(`Dash4 — ${TARGET_LABEL[s.target]}`)
  const items = [
    { label: 'Ouvrir Dash4', click: showMain },
    { label: 'Tableau de bord…', click: openDashboard },
    { type: 'separator' },
    { label: `Serveur : ${TARGET_LABEL[s.target]}`, enabled: false },
    { label: `Serveur local : ${s.local.message || s.local.status}`, enabled: false },
    { label: 'Copier les données maintenant', enabled: s.local.hasAccount && !s.local.syncing, click: () => void localServer.syncNow() },
    { label: 'Réglages…', click: openSettings },
  ]
  if (updater?.state.status === 'ready') {
    items.push({ type: 'separator' }, { label: `Installer la version ${updater.state.version} et redémarrer`, click: () => installUpdate() })
  }
  items.push({ type: 'separator' }, { label: 'Quitter Dash4 Desktop', click: () => quit() })
  tray.setContextMenu(Menu.buildFromTemplate(items))
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Fichier',
      submenu: [
        { label: 'Tableau de bord…', accelerator: 'CmdOrCtrl+Shift+D', click: openDashboard },
        { label: 'Réglages…', accelerator: 'CmdOrCtrl+,', click: openSettings },
        { label: 'Copier les données maintenant', click: () => void localServer.syncNow() },
        { type: 'separator' },
        { label: 'Fermer la fenêtre', role: 'close' },
        { label: 'Quitter Dash4 Desktop', accelerator: 'CmdOrCtrl+Q', click: () => quit() },
      ],
    },
    { label: 'Édition', submenu: [{ role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, { type: 'separator' }, { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' }, { role: 'selectAll', label: 'Tout sélectionner' }] },
    {
      label: 'Affichage',
      submenu: [
        { role: 'reload', label: 'Recharger' },
        { role: 'forceReload', label: 'Recharger sans le cache' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Taille normale' },
        { role: 'zoomIn', label: 'Agrandir' },
        { role: 'zoomOut', label: 'Réduire' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' },
        { role: 'toggleDevTools', label: 'Outils de développement' },
      ],
    },
    {
      label: 'Aide',
      submenu: [
        { label: 'Rechercher une mise à jour', click: async () => notify('Dash4 Desktop', (await updater.check()).message || 'Recherche lancée.') },
        { label: 'Ouvrir le journal du serveur local', click: () => void shell.openPath(localServer.logFile) },
        { label: 'À propos', click: () => dialog.showMessageBox({ type: 'info', title: 'Dash4 Desktop', message: `Dash4 Desktop ${app.getVersion()}`, detail: `Electron ${process.versions.electron} · ${os.platform()} ${os.arch()}` }) },
      ],
    },
  ]))
}

// ---------------------------------------------------------------- démarrage à l'ouverture de session

function applyStartAtLogin(enabled) {
  if (!app.isPackaged) return
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] })
    return
  }
  const file = path.join(os.homedir(), '.config', 'autostart', 'dash4-desktop.desktop')
  if (!enabled) return fs.rmSync(file, { force: true })
  const exec = process.env.APPIMAGE || process.execPath
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Dash4 Desktop\nExec="${exec}" --hidden\nX-GNOME-Autostart-enabled=true\n`)
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.on('dash4:config', (e) => {
    e.returnValue = { version: app.getVersion(), notifications: settings.get().notifications.enabled, printHook: PRINT_HOOK }
  })
  ipcMain.on('dash4:notify', (_e, n) => {
    if (settings.get().notifications.enabled) notify(n.title, n.body)
  })
  ipcMain.on('dash4:badge', (_e, count) => {
    app.setBadgeCount?.(count)
    if (process.platform === 'win32' && mainWindow) {
      mainWindow.setOverlayIcon(count ? nativeImage.createFromPath(path.join(ASSETS, 'badge.png')) : null, count ? `${count} notification(s)` : '')
    }
  })
  ipcMain.on('dash4:open-settings', openSettings)
  ipcMain.handle('dash4:print-page', (e) => printContents(e.sender, settings.get().printing))
  ipcMain.handle('dash4:print-file', async (_e, bytes, mime) => {
    if (!['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) return { ok: false, reason: 'format' }
    try {
      return await printFile(bytes, mime, settings.get().printing)
    } catch (err) {
      notify('Impression impossible', err.message)
      return { ok: false, reason: err.message }
    }
  })

  // Réglages
  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:status', () => status())
  ipcMain.handle('settings:save', (_e, partial) => settings.update(partial))
  ipcMain.handle('settings:printers', () => (mainWindow ?? settingsWindow).webContents.getPrintersAsync())
  ipcMain.handle('settings:login', async (_e, email, password) => {
    const { token } = await login(settings.get().onlineUrl, email, password)
    settings.setSecret('syncToken', token)
    settings.update({ localServer: { adminEmail: email } })
    broadcast()
    void localServer.syncNow({ force: true })
  })
  ipcMain.handle('settings:logout', async () => {
    const token = settings.getSecret('syncToken')
    if (token) await logout(settings.get().onlineUrl, token)
    settings.setSecret('syncToken', null)
    broadcast()
  })
  ipcMain.handle('settings:app-key', async (_e, key) => {
    if (key && !/^base64:[A-Za-z0-9+/=]{40,}$/.test(key)) throw new Error('Clé invalide : elle commence par « base64: ».')
    settings.setSecret('appKey', key || null)
    if (localServer.isReady()) await localServer.restart()
    broadcast()
  })
  ipcMain.handle('settings:sync-now', () => localServer.syncNow({ force: true }))
  ipcMain.handle('settings:restart-local', () => localServer.restart())
  ipcMain.handle('settings:check-updates', () => updater.check())
  ipcMain.handle('settings:open-log', () => shell.openPath(localServer.logFile))
  ipcMain.handle('settings:open-dashboard', () => openDashboard())
  ipcMain.handle('settings:open-settings', () => openSettings())
  ipcMain.handle('dashboard:data', () => dashboardData())
  ipcMain.handle('dashboard:open-data-dir', () => shell.openPath(app.getPath('userData')))
}

// ---------------------------------------------------------------- vie de l'application

function installUpdate() {
  quitting = true
  void shutdown().then(() => updater.installNow())
}

let shuttingDown = null
function shutdown() {
  shuttingDown ??= (async () => {
    monitor?.stop()
    stats?.save()
    await localServer?.stop()
    const closing = new Promise((r) => (gateway ? gateway.close(() => r()) : r()))
    gateway?.closeAllConnections?.()
    await closing
  })()
  return shuttingDown
}

function quit() {
  quitting = true
  app.quit()
}

app.on('second-instance', showMain)
app.on('before-quit', (e) => {
  quitting = true
  if (!shuttingDown) {
    e.preventDefault()
    void shutdown().finally(() => app.exit(0))
  }
})
app.on('window-all-closed', () => {
  // On reste dans la zone de notification
})

app.whenReady().then(async () => {
  app.setAppUserModelId('info.yonkou.dash4.desktop')
  settings = new SettingsStore(app.getPath('userData'), safeStorage)
  stats = new Stats(app.getPath('userData'))
  setInterval(() => stats.save(), 60000).unref()
  monitor = new ServerMonitor({ getSettings: () => settings.get(), isLocalReady: () => localServer.isReady() })
  localServer = new LocalServer({
    dataDir: app.getPath('userData'),
    apiSource: path.join(RESOURCES, 'api'),
    settings,
    isOnlineUp: () => monitor.onlineUp,
    lanAddress,
  })
  updater = new Updater((m) => localServer.log('[mise à jour] ' + m))

  registerIpc()
  buildMenu()

  monitor.on('check', (ok, ms) => stats.recordCheck(ok, ms))
  monitor.on('target', (target) => {
    stats.recordSwitch(target)
    notify(
      target === 'local' ? 'Mode local — consultation seule' : 'Serveur principal de retour',
      target === 'local'
        ? 'Le serveur principal ne répond plus : Dash4 utilise la copie du bureau. Aucune modification possible.'
        : 'Dash4 utilise de nouveau le serveur principal : les modifications sont possibles.',
    )
    // Une copie dès le retour du serveur principal
    if (target === 'online') void localServer.syncNow()
  })
  monitor.on('status', broadcast)
  localServer.on('status', () => {
    monitor.refresh()
    broadcast()
  })
  updater.on('status', broadcast)
  updater.on('downloaded', (version) => notify('Mise à jour prête', `Dash4 Desktop ${version} sera installé à la fermeture, ou tout de suite depuis l'icône de la zone de notification.`))

  settings.onChange((now, before) => {
    if (now.port !== before.port || now.shareOnNetwork !== before.shareOnNetwork) void restartGateway()
    const l = now.localServer
    const b = before.localServer
    const c = JSON.stringify(now.components) !== JSON.stringify(before.components)
    if (l.enabled !== b.enabled || l.mariadbPort !== b.mariadbPort || l.phpPort !== b.phpPort || c) void localServer.restart()
    if (now.onlineUrl !== before.onlineUrl || now.serverMode !== before.serverMode) void monitor.checkNow()
    if (now.startAtLogin !== before.startAtLogin) applyStartAtLogin(now.startAtLogin)
    if (now.updates.auto !== before.updates.auto) updater.configure(now.updates)
    broadcast()
  })

  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, process.platform === 'win32' ? 'tray.ico' : 'tray.png')))
  tray.on('click', showMain)
  refreshTray()

  try {
    await startGateway()
  } catch (e) {
    dialog.showErrorBox('Dash4 Desktop', e.message)
  }
  monitor.start()
  createMainWindow()
  if (process.argv.includes('--settings')) openSettings()
  if (process.argv.includes('--dashboard')) openDashboard()
  applyStartAtLogin(settings.get().startAtLogin)
  updater.init(settings.get().updates)
  void localServer.start()
})
