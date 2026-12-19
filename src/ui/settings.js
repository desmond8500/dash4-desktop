'use strict'
/* global settingsApi */
const $ = (id) => document.getElementById(id)
let current = null

const LOCAL_LABELS = {
  disabled: ['Désactivé', 'warn'],
  stopped: ['Arrêté', 'warn'],
  installing: ['Installation…', 'warn'],
  starting: ['Démarrage…', 'warn'],
  waiting: ['En attente de la première copie', 'warn'],
  ready: ['Prêt', 'ok'],
  error: ['Erreur', 'bad'],
}

function badge(el, text, kind) {
  el.textContent = ''
  const span = document.createElement('span')
  span.className = 'badge ' + kind
  span.textContent = text
  el.appendChild(span)
}

function fmt(iso) {
  return iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'jamais'
}

function renderStatus(s) {
  $('version').textContent = 'Version ' + s.version
  badge($('st-target'), s.target === 'local' ? 'Serveur local (consultation seule)' : 'Serveur principal', s.target === 'local' ? 'warn' : 'ok')
  badge($('st-online'), s.onlineUp ? 'Répond' : 'Injoignable', s.onlineUp ? 'ok' : 'bad')
  const [label, kind] = LOCAL_LABELS[s.local.status] || [s.local.status, 'warn']
  badge($('st-local'), label + (s.local.syncing ? ' · copie en cours' : ''), kind)
  $('st-sync').textContent = fmt(s.local.lastSync)
  $('st-lan').textContent = s.lanUrl || 'non partagé'
  const msg = s.local.lastSyncError || (s.local.status === 'error' ? s.local.message : '')
  $('st-error').hidden = !msg
  $('st-error').textContent = msg
  const p = s.local.progress
  $('st-progress').hidden = !(s.local.syncing || s.local.status === 'installing') || p == null
  $('st-progress').firstElementChild.style.width = Math.round((p || 0) * 100) + '%'
  $('st-progress').title = s.local.message || ''

  $('account-connected').hidden = !s.local.hasAccount
  $('account-form').hidden = s.local.hasAccount
  $('account-email').textContent = current?.localServer.adminEmail || ''
  $('btn-sync').disabled = !!s.local.syncing
  $('appkey-state').textContent = s.local.hasAppKey ? 'Clé enregistrée.' : 'Aucune clé : les informations bancaires ne seront pas lisibles en mode local.'
  $('update-state').textContent = s.update?.message || ''
}

function fill(s) {
  current = s
  document.querySelectorAll('input[name=serverMode]').forEach((r) => (r.checked = r.value === s.serverMode))
  $('onlineUrl').value = s.onlineUrl
  $('port').value = s.port
  $('shareOnNetwork').checked = s.shareOnNetwork
  $('localEnabled').checked = s.localServer.enabled
  $('syncInterval').value = s.localServer.syncIntervalMinutes
  $('adminEmail').value = s.localServer.adminEmail
  $('mariadbPort').value = s.localServer.mariadbPort
  $('phpPort').value = s.localServer.phpPort
  $('phpBinary').value = s.components.phpBinary
  $('mariadbDir').value = s.components.mariadbDir
  $('phpUrl').value = s.components.phpUrl
  $('mariadbUrl').value = s.components.mariadbUrl
  $('printDirect').checked = s.printing.direct
  $('notifications').checked = s.notifications.enabled
  $('startAtLogin').checked = s.startAtLogin
  $('autoUpdate').checked = s.updates.auto
  void loadPrinters(s.printing.printer)
}

async function loadPrinters(selected) {
  const sel = $('printer')
  const printers = await settingsApi.printers().catch(() => [])
  sel.length = 1
  for (const p of printers) {
    const o = document.createElement('option')
    o.value = p.name
    o.textContent = (p.displayName || p.name) + (p.isDefault ? ' (par défaut)' : '')
    sel.appendChild(o)
  }
  sel.value = printers.some((p) => p.name === selected) ? selected : ''
}

function collect() {
  return {
    serverMode: document.querySelector('input[name=serverMode]:checked')?.value || 'auto',
    onlineUrl: $('onlineUrl').value.trim(),
    port: Number($('port').value),
    shareOnNetwork: $('shareOnNetwork').checked,
    startAtLogin: $('startAtLogin').checked,
    localServer: {
      enabled: $('localEnabled').checked,
      syncIntervalMinutes: Number($('syncInterval').value),
      mariadbPort: Number($('mariadbPort').value),
      phpPort: Number($('phpPort').value),
    },
    components: {
      phpBinary: $('phpBinary').value.trim(),
      mariadbDir: $('mariadbDir').value.trim(),
      phpUrl: $('phpUrl').value.trim(),
      mariadbUrl: $('mariadbUrl').value.trim(),
    },
    printing: { direct: $('printDirect').checked, printer: $('printer').value },
    notifications: { enabled: $('notifications').checked },
    updates: { auto: $('autoUpdate').checked },
  }
}

function say(text, error = false) {
  $('saved').textContent = text
  $('saved').className = error ? 'error' : 'muted'
}

async function guard(button, fn) {
  button.disabled = true
  try {
    await fn()
  } catch (e) {
    say(e.message || String(e), true)
  } finally {
    button.disabled = false
  }
}

$('btn-save').addEventListener('click', (e) => guard(e.currentTarget, async () => {
  fill(await settingsApi.save(collect()))
  say('Réglages enregistrés.')
}))

$('account-form').addEventListener('submit', (e) => {
  e.preventDefault()
  const btn = e.currentTarget.querySelector('button')
  void guard(btn, async () => {
    say('Connexion…')
    await settingsApi.login($('adminEmail').value.trim(), $('adminPassword').value)
    $('adminPassword').value = ''
    fill(await settingsApi.get())
    say('Compte connecté : la copie des données commence.')
  })
})

$('btn-logout').addEventListener('click', (e) => guard(e.currentTarget, async () => {
  await settingsApi.logout()
  say('Compte déconnecté : la copie des données est arrêtée.')
}))

$('btn-sync').addEventListener('click', (e) => guard(e.currentTarget, async () => {
  say('Copie en cours…')
  await settingsApi.syncNow()
}))

$('btn-appkey').addEventListener('click', (e) => guard(e.currentTarget, async () => {
  await settingsApi.setAppKey($('appKey').value.trim())
  $('appKey').value = ''
  say('Clé enregistrée.')
}))

$('btn-restart').addEventListener('click', (e) => guard(e.currentTarget, async () => {
  say('Redémarrage du serveur local…')
  await settingsApi.restartLocal()
}))

$('btn-dashboard').addEventListener('click', () => settingsApi.openDashboard())
$('btn-log').addEventListener('click', () => settingsApi.openLog())
$('btn-update').addEventListener('click', (e) => guard(e.currentTarget, async () => {
  const s = await settingsApi.checkUpdates()
  say(s.message || '')
}))

settingsApi.onStatus(renderStatus)
;(async () => {
  fill(await settingsApi.get())
  renderStatus(await settingsApi.status())
})()
