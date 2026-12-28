import { registerSW } from 'virtual:pwa-register'
import { unsaved } from './utils/unsaved.js'

// The installed app runs from the service worker's offline copy. On its own it
// fetched a new version in the background but kept showing the old one until
// the app was fully closed and reopened — and a phone app resumed from the
// background never even checked. So a deploy could sit unseen for days.
//
// Now: look for a new version whenever the app comes back to the foreground,
// and reload into it as soon as it is ready — unless there is unsaved text or an
// open dialog. Then check again each time the app is switched away from or back
// to, so a half-written note is never thrown out.

const typing = () => {
  const el = document.activeElement
  return Boolean(el && (el.matches('input, textarea, select') || el.isContentEditable))
}

const reloadWhenSafe = () => {
  const attempt = () => {
    if (unsaved()) return
    // An empty focused field may be about to be typed in; hidden, it is not.
    if (typing() && document.visibilityState !== 'hidden') return
    document.removeEventListener('visibilitychange', attempt)
    window.location.reload()
  }
  document.addEventListener('visibilitychange', attempt)
  attempt()
}

export function registerUpdates() {
  // Left by older versions, which saved every sync response here for good.
  // Firestore keeps its own offline copy.
  if ('caches' in window) caches.delete('firebase-cache').catch(() => {})
  // The browser's own signal that a new version has taken over. The library's
  // (onNeedReload) goes quiet for good after one failed download. The very first
  // install also takes over, but there is no older page to replace then.
  let replacing = Boolean(navigator.serviceWorker?.controller)
  let waiting = false
  navigator.serviceWorker?.addEventListener('controllerchange', () => {
    if (replacing && !waiting) { waiting = true; reloadWhenSafe() }
    replacing = true
  })
  registerSW({
    immediate: true,
    onNeedReload: () => {},
    onRegisteredSW(_url, registration) {
      if (!registration) return
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') registration.update().catch(() => {})
      })
    },
  })
}
