import { useEffect } from 'react'

const BASE_TITLE = 'Planner'
const FAVICON_HREF = '/favicon.svg'

// Same artwork as public/favicon.svg, plus a red dot badge in the corner.
// Built as a string rather than fetched/canvas-drawn so swapping it in is
// synchronous and needs no network round trip.
const BADGED_FAVICON = `data:image/svg+xml,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#0A0C10"/>
  <path d="M136 268 L222 354 L382 158" stroke="#FF6B00" stroke-width="60" stroke-linecap="butt" stroke-linejoin="miter" fill="none"/>
  <circle cx="400" cy="112" r="88" fill="#FF3B5C" stroke="#0A0C10" stroke-width="16"/>
</svg>
`)}`

// Makes unfinished due-today tasks hard to miss outside the open tab itself:
// the favicon gets a red dot the whole time, and the tab title alternates
// with a warning while the tab is in the background (the classic "you have
// unread messages" trick) — both pointless once the tab is focused or there
// is nothing left due today.
export function useDueTodayAlert(count) {
  useEffect(() => {
    const link = document.querySelector('link[rel="icon"][type="image/svg+xml"]')
    if (link) link.href = count > 0 ? BADGED_FAVICON : FAVICON_HREF
    return () => { if (link) link.href = FAVICON_HREF }
  }, [count])

  useEffect(() => {
    if (!count) { document.title = BASE_TITLE; return }

    let flipped = false
    const tick = () => {
      if (document.hidden) {
        flipped = !flipped
        document.title = flipped ? `⚠ ${count} Due Today` : BASE_TITLE
      } else {
        document.title = BASE_TITLE
      }
    }
    const id = setInterval(tick, 1200)
    // Snap back the moment the tab regains focus, rather than waiting out
    // whatever's left of the current interval.
    const onVisible = () => { if (!document.hidden) document.title = BASE_TITLE }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
      document.title = BASE_TITLE
    }
  }, [count])
}
