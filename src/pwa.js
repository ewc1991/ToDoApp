import { registerSW } from 'virtual:pwa-register'

// The installed app runs from the service worker's offline copy. On its own it
// fetched a new version in the background but kept showing the old one until
// the app was fully closed and reopened — and a phone app resumed from the
// background never even checked. So a deploy could sit unseen for days.
//
// Now: look for a new version whenever the app comes back to the foreground,
// and reload into it as soon as it is ready — unless something is being typed,
// in which case wait until the app is switched away from, so a half-written
// note is never thrown out.

const typing = () => {
  const el = document.activeElement
  return Boolean(el && (el.matches('input, textarea, select') || el.isContentEditable))
}

const reloadWhenSafe = () => {
  if (!typing()) {
    window.location.reload()
    return
  }
  const onHide = () => {
    if (document.visibilityState === 'hidden') window.location.reload()
  }
  document.addEventListener('visibilitychange', onHide)
}

export function registerUpdates() {
  registerSW({
    immediate: true,
    onNeedReload: reloadWhenSafe,
    onRegisteredSW(_url, registration) {
      if (!registration) return
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') registration.update().catch(() => {})
      })
    },
  })
}
