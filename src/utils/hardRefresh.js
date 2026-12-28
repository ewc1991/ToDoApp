// Clears the app's offline files and reloads. Removing the service worker also
// cancels this device's push subscription, so leave a note to renew it after
// the reload (see Header).
const RESUBSCRIBE_KEY = 'planner-resubscribe-push'

export async function hardRefresh() {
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
}

export const shouldResubscribe = () => {
  try { return localStorage.getItem(RESUBSCRIBE_KEY) === '1' } catch { return false }
}
export const clearResubscribe = () => {
  try { localStorage.removeItem(RESUBSCRIBE_KEY) } catch { /* storage blocked */ }
}
