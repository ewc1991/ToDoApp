// Clears the app's offline files and reloads. Removing the service worker also
// cancels this device's push subscription, so leave a note to renew it after
// the reload (see Header). Resolves to false, having cleared nothing, when the
// site can't be reached: without those files the app would not open again until
// it could.
const RESUBSCRIBE_KEY = 'planner-resubscribe-push'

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
      if (subs.some(Boolean)) localStorage.setItem(RESUBSCRIBE_KEY, '1')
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

export const shouldResubscribe = () => {
  try { return localStorage.getItem(RESUBSCRIBE_KEY) === '1' } catch { return false }
}
export const clearResubscribe = () => {
  try { localStorage.removeItem(RESUBSCRIBE_KEY) } catch { /* storage blocked */ }
}
