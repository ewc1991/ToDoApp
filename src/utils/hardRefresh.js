// Clears the app's offline files and reloads. Removing the service worker also
// cancels this device's push subscription; the note that this device wants
// notifications has it renewed after the reload (see Header). Resolves to false,
// having cleared nothing, when the site can't be reached: without those files
// the app would not open again until it could.
const WANTS_PUSH_KEY = 'planner-resubscribe-push'

export const REFRESH_OFFLINE = "Couldn't reach the server, so nothing was cleared. Check your connection and try again."

// The query string keeps the service worker from answering out of its own cache.
// The type is checked because a Wi-Fi sign-in page answers every address.
async function siteReachable() {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const res = await fetch(`/favicon.svg?probe=${Date.now()}`, { cache: 'no-store', signal: controller.signal })
    return res.ok && (res.headers.get('content-type') || '').includes('svg')
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export async function hardRefresh() {
  if (!(await siteReachable())) return false
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations()
      const subs = await Promise.all(regs.map(r => r.pushManager?.getSubscription()))
      if (subs.some(Boolean)) rememberPush()
      await Promise.all(regs.map(r => r.unregister()))
    }
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map(k => caches.delete(k)))
    }
  } catch {
    // Best effort — reload regardless.
  }
  window.location.reload()
  return true
}

// Whether notifications were turned on here. Kept until sign-out, because the
// browser or the server can drop a subscription without telling anyone.
export const wantsPush = () => {
  try { return localStorage.getItem(WANTS_PUSH_KEY) === '1' } catch { return false }
}
export const rememberPush = () => {
  try { localStorage.setItem(WANTS_PUSH_KEY, '1') } catch { /* storage blocked */ }
}
export const forgetPush = () => {
  try { localStorage.removeItem(WANTS_PUSH_KEY) } catch { /* storage blocked */ }
}
