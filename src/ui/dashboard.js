'use strict'
/* global settingsApi */
const $ = (id) => document.getElementById(id)

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—')
const fmtInt = (n) => (n == null ? '—' : Number(n).toLocaleString('fr-FR'))

function fmtBytes(n) {
  if (n == null) return '—'
  const units = ['o', 'Ko', 'Mo', 'Go', 'To']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toLocaleString('fr-FR', { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`
}

function fmtMinutes(m) {
  if (m == null) return '—'
  if (m < 1) return 'moins d\'une minute'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h} h ${String(m % 60).padStart(2, '0')}`
  return `${Math.floor(h / 24)} jours`
}

const fmtSeconds = (ms) => (ms == null ? '—' : `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`)

function badge(el, text, kind) {
  el.textContent = ''
  const span = document.createElement('span')
  span.className = 'badge ' + kind
  span.textContent = text
  el.appendChild(span)
}

function cell(tr, text, cls) {
  const td = document.createElement('td')
  td.textContent = text
  if (cls) td.className = cls
  tr.appendChild(td)
  return td
}

function list(el, items, empty, render) {
  el.textContent = ''
  if (!items.length) {
    const li = document.createElement('li')
    li.className = 'muted'
    li.textContent = empty
    el.appendChild(li)
    return
  }
  for (const it of items) {
    const li = document.createElement('li')
    render(li, it)
    el.appendChild(li)
  }
}

const LEVEL_KIND = { fresh: 'ok', late: 'warn', stale: 'bad', never: 'warn' }

function renderLevel(d) {
  const { level } = d.local
  const s = d.status
  $('subtitle').textContent = s.target === 'local'
    ? 'Dash4 fonctionne sur la copie du bureau (consultation seule).'
    : 'Dash4 fonctionne sur le serveur principal.'

  // Copie de la base
  $('t-age').textContent = level.ageMinutes == null ? 'Jamais' : 'il y a ' + fmtMinutes(level.ageMinutes)
  $('t-age-note').textContent = ''
  badge($('t-age-note'), level.label, LEVEL_KIND[level.level])
  if (s.local.lastSync) $('t-age-note').append(' ' + fmtDate(s.local.lastSync))

  // Fichiers
  const pct = level.filesPercent
  $('t-files').textContent = pct == null ? '—' : `${pct.toLocaleString('fr-FR')} %`
  $('t-files-note').textContent = level.remoteFiles == null
    ? `${fmtInt(level.localFiles)} fichiers`
    : `${fmtInt(Math.min(level.localFiles, level.remoteFiles))} sur ${fmtInt(level.remoteFiles)} · ${fmtBytes(level.localBytes)}`
  $('t-files-bar').firstElementChild.style.width = (pct || 0) + '%'
  $('t-files-bar').setAttribute('aria-valuenow', String(pct || 0))
  $('t-files-bar').setAttribute('aria-valuemin', '0')
  $('t-files-bar').setAttribute('aria-valuemax', '100')

  // Base
  const db = d.local.database
  if (db && !db.error) {
    $('t-db').textContent = fmtBytes(db.bytes)
    $('t-db-note').textContent = `${fmtInt(db.tables)} tables · ~${fmtInt(db.rows)} lignes · ${db.name}`
  } else {
    $('t-db').textContent = '—'
    $('t-db-note').textContent = db?.error || 'Pas encore de copie'
  }

  // Prochaine copie
  if (s.local.syncing) {
    $('t-next').textContent = 'En cours'
    $('t-next-note').textContent = s.local.message || ''
  } else if (!s.local.hasAccount) {
    $('t-next').textContent = '—'
    $('t-next-note').textContent = 'Aucun compte de copie connecté'
  } else if (!s.onlineUp) {
    $('t-next').textContent = 'En attente'
    $('t-next-note').textContent = 'Au retour du serveur principal'
  } else {
    const next = d.local.nextSync ? Date.parse(d.local.nextSync) : Date.now()
    const inMin = Math.max(0, Math.round((next - Date.now()) / 60000))
    $('t-next').textContent = inMin < 1 ? 'Imminente' : 'dans ' + fmtMinutes(inMin)
    $('t-next-note').textContent = `Toutes les ${d.local.intervalMinutes} min`
  }
  $('btn-sync').disabled = !!s.local.syncing || !s.local.hasAccount

  const err = s.local.lastSyncError || (s.local.status === 'error' ? s.local.message : '')
  $('sync-error').hidden = !err
  $('sync-error').textContent = err

  list($('counts'), db?.counts || [], 'Aucune copie pour le moment.', (li, c) => {
    const b = document.createElement('strong')
    b.textContent = fmtInt(c.count)
    li.append(b, c.label)
  })
}

let tip = null
function showTip(e, text) {
  if (!tip) {
    tip = document.createElement('div')
    tip.className = 'tooltip'
    tip.setAttribute('role', 'tooltip')
    document.body.appendChild(tip)
  }
  tip.textContent = text
  tip.hidden = false
  const r = e.currentTarget.getBoundingClientRect()
  tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, r.left + r.width / 2 - tip.offsetWidth / 2)) + 'px'
  tip.style.top = r.top - tip.offsetHeight - 8 + 'px'
}
const hideTip = () => tip && (tip.hidden = true)

function describe(h) {
  return h.ok
    ? `${fmtDate(h.at)} — ${fmtSeconds(h.durationMs)} · base ${fmtBytes(h.dbBytes)} · ${fmtInt(h.filesDownloaded)} fichier(s) copiés`
    : `${fmtDate(h.at)} — échec : ${h.error || 'erreur inconnue'}`
}

function renderHistory(d) {
  const history = d.local.history
  const tbody = $('history')
  tbody.textContent = ''
  if (!history.length) {
    const tr = document.createElement('tr')
    cell(tr, 'Aucune copie pour le moment.', 'muted').colSpan = 7
    tbody.appendChild(tr)
  }
  for (const h of history) {
    const tr = document.createElement('tr')
    cell(tr, fmtDate(h.at))
    const res = cell(tr, '')
    badge(res, h.ok ? 'Réussie' : 'Échec', h.ok ? 'ok' : 'bad')
    if (!h.ok && h.error) res.title = h.error
    cell(tr, fmtSeconds(h.durationMs), 'num')
    cell(tr, h.ok ? fmtBytes(h.dbBytes) : '—', 'num')
    cell(tr, h.ok ? `${fmtInt(h.filesDownloaded)} (${fmtBytes(h.filesBytes)})` : '—', 'num')
    cell(tr, h.ok ? fmtInt(h.filesDeleted) : '—', 'num')
    cell(tr, h.ok ? fmtInt(h.filesFailed) : '—', 'num')
    tbody.appendChild(tr)
  }

  // Barres : durée des copies, de la plus ancienne à la plus récente
  const bars = $('chart-bars')
  bars.textContent = ''
  $('chart').hidden = history.length < 2
  const ordered = [...history].reverse()
  const max = Math.max(1, ...ordered.map((h) => h.durationMs || 0))
  for (const h of ordered) {
    const hit = document.createElement('div')
    hit.className = 'hit'
    hit.tabIndex = 0
    hit.setAttribute('aria-label', describe(h))
    const b = document.createElement('div')
    b.className = 'b' + (h.ok ? '' : ' fail')
    b.style.height = Math.max(3, ((h.durationMs || 0) / max) * 100) + '%'
    hit.appendChild(b)
    hit.addEventListener('mouseenter', (e) => showTip(e, describe(h)))
    hit.addEventListener('focus', (e) => showTip(e, describe(h)))
    hit.addEventListener('mouseleave', hideTip)
    hit.addEventListener('blur', hideTip)
    bars.appendChild(hit)
  }

  const failed = d.local.failedFiles
  $('failed').hidden = !failed.length
  list($('failed-list'), failed, '', (li, f) => (li.textContent = f))
}

function renderOnline(d) {
  const s = d.status
  const st = d.stats
  badge($('o-target'), s.target === 'local' ? 'Serveur local' : 'Serveur principal', s.target === 'local' ? 'warn' : 'ok')
  badge($('o-state'), s.onlineUp ? 'Répond' : 'Injoignable', s.onlineUp ? 'ok' : 'bad')
  $('o-latency').textContent = st.online.lastLatencyMs == null ? '—' : `${st.online.lastLatencyMs} ms (moyenne ${st.online.avgLatencyMs} ms)`
  $('o-avail').textContent = st.online.availability == null ? '—' : `${st.online.availability.toLocaleString('fr-FR')} % sur ${fmtInt(st.online.checks)} vérifications depuis l'ouverture`
  $('o-switches').textContent = `${fmtInt(st.switches.count)} depuis le ${fmtDate(st.since)}`
  $('o-localtime').textContent = `${fmtMinutes(st.switches.localMinutes7d)} sur 7 jours · ${fmtMinutes(st.switches.localMinutes30d)} sur 30 jours`
  list($('switches'), st.switches.recent, 'Aucune bascule.', (li, sw) => {
    li.textContent = `${fmtDate(sw.at)} — ${sw.to === 'local' ? 'passage en mode local' : 'retour au serveur principal'}`
  })
}

function renderUsage(d) {
  const st = d.stats
  const line = (r) => `${fmtInt(r.online + r.local)} API (${fmtInt(r.local)} en local) · ${fmtInt(r.web)} pages · ${fmtInt(r.storage)} fichiers`
  $('u-session').textContent = line(st.session)
  $('u-total').textContent = line(st.total)
  $('u-avg').textContent = st.apiAvgMs == null ? '—' : `${st.apiAvgMs} ms (200 dernières requêtes)`
  $('u-errors').textContent = `${fmtInt(st.session.errors)} cette session · ${fmtInt(st.total.errors)} au total`
  $('u-lan').textContent = d.status.lanUrl || 'Non partagé'
  list($('clients'), st.clients, 'Aucun.', (li, c) => {
    li.textContent = `${c.ip === '127.0.0.1' ? 'ce poste' : c.ip} — vu ${fmtDate(c.lastSeen)}`
  })
}

function renderMachine(d) {
  const v = d.local.versions
  $('m-version').textContent = `${d.app.version} · Electron ${d.app.electron} · ${d.app.platform}`
  $('m-uptime').textContent = fmtMinutes(d.app.uptimeMinutes)
  $('m-api').textContent = v.api || '—'
  $('m-components').textContent = `PHP ${v.php || '—'} · MariaDB ${v.mariadb || '—'}`
  const disk = d.local.disk
  $('m-disk').textContent = disk ? `base ${fmtBytes(disk.database)} · fichiers ${fmtBytes(disk.files)} · composants ${fmtBytes(disk.components)}` : '—'
  $('m-update').textContent = d.status.update?.message || '—'
}

let loading = false
async function refresh() {
  if (loading) return
  loading = true
  try {
    const d = await settingsApi.dashboard()
    renderLevel(d)
    renderHistory(d)
    renderOnline(d)
    renderUsage(d)
    renderMachine(d)
  } catch (e) {
    $('subtitle').textContent = 'Tableau de bord indisponible : ' + (e.message || e)
  } finally {
    loading = false
  }
}

$('btn-sync').addEventListener('click', async (e) => {
  e.currentTarget.disabled = true
  await settingsApi.syncNow().catch(() => {})
  void refresh()
})
$('btn-settings').addEventListener('click', () => settingsApi.openSettings())
$('btn-log').addEventListener('click', () => settingsApi.openLog())
$('btn-dir').addEventListener('click', () => settingsApi.openDataDir())

// Changements d'état (copie en cours…) : rafraîchir, au plus une fois par seconde
let pending = null
settingsApi.onStatus(() => {
  pending ??= setTimeout(() => {
    pending = null
    void refresh()
  }, 1000)
})
void refresh()
setInterval(refresh, 5000)
