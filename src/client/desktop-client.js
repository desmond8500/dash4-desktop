/* Dash4 Desktop — script ajouté par la passerelle du poste à l'interface web (fenêtre de l'application
 * et navigateurs des autres postes du bureau) : bandeau « Mode local » et, dans l'application,
 * notifications du système. Aucune donnée ne quitte le poste. */
(function () {
  'use strict'
  if (window.__dash4DesktopClient) return
  window.__dash4DesktopClient = true

  var desktop = window.dash4Desktop || null // présent seulement dans la fenêtre de Dash4 Desktop
  var banner = null

  function ensureBanner() {
    if (banner) return banner
    banner = document.createElement('div')
    banner.setAttribute('role', 'status')
    banner.setAttribute('aria-live', 'polite')
    banner.id = 'dash4-desktop-banner'
    banner.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:12px', 'transform:translateX(-50%)', 'z-index:2147483000',
      'background:#7c2d12', 'color:#fff', 'font:600 14px/1.35 Montserrat Variable,system-ui,sans-serif',
      'padding:8px 16px', 'border-radius:999px', 'box-shadow:0 4px 16px rgba(0,0,0,.25)',
      'display:none', 'max-width:calc(100vw - 24px)', 'text-align:center',
    ].join(';')
    document.body.appendChild(banner)
    return banner
  }

  function showStatus(s) {
    if (!document.body) return
    var b = ensureBanner()
    var text = ''
    if (s.target === 'local') {
      text = s.local && s.local.status === 'ready'
        ? 'Mode local — consultation seule' + (s.local.lastSync ? ' · données du ' + formatDate(s.local.lastSync) : '')
        : s.serverMode === 'local'
          ? 'Serveur local pas encore prêt'
          : 'Serveur principal injoignable — serveur local pas encore prêt'
    }
    b.textContent = text
    b.style.display = text ? 'block' : 'none'
  }

  function formatDate(iso) {
    try {
      return new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    } catch (e) {
      return iso
    }
  }

  function pollStatus() {
    fetch('/__desktop/status', { cache: 'no-store' })
      .then(function (r) { return r.json() })
      .then(showStatus)
      .catch(function () {})
  }

  // --- Notifications du système (fenêtre de l'application seulement) ---
  var SEEN_KEY = 'dash4.desktop.seenNotifications'
  var primed = false

  function seen() {
    try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') } catch (e) { return [] }
  }

  function pollNotifications() {
    if (!desktop || !desktop.notificationsEnabled()) return
    var token = localStorage.getItem('dash4.token')
    if (!token) return
    fetch('/api/v1/notifications?unread=1&per_page=20', {
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
      cache: 'no-store',
    })
      .then(function (r) { return r.ok ? r.json() : null })
      .then(function (body) {
        if (!body || !Array.isArray(body.data)) return
        var known = seen()
        var fresh = body.data.filter(function (n) { return known.indexOf(n.id) === -1 })
        // Au premier passage, on ne rejoue pas les anciennes notifications non lues
        if (primed) {
          fresh.slice(0, 5).forEach(function (n) {
            desktop.notify({ title: n.title || 'Dash4', body: n.body || '' })
          })
        }
        primed = true
        var ids = known.concat(fresh.map(function (n) { return n.id })).slice(-300)
        localStorage.setItem(SEEN_KEY, JSON.stringify(ids))
        desktop.setBadge(body.meta && body.meta.unread_count || 0)
      })
      .catch(function () {})
  }

  function start() {
    pollStatus()
    setInterval(pollStatus, 10000)
    if (desktop) {
      setTimeout(pollNotifications, 3000)
      setInterval(pollNotifications, 60000)
      desktop.onStatus && desktop.onStatus(showStatus)
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
