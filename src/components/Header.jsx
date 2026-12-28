import React, { useState, useEffect, useRef } from 'react'
import { doc, setDoc, deleteDoc } from 'firebase/firestore'
import ConfirmDialog from './Popups/ConfirmDialog.jsx'
import { useApp } from '../store/AppContext.jsx'
import { useAuth } from '../store/AuthContext.jsx'
import { db } from '../firebase'
import { hardRefresh, REFRESH_OFFLINE, wantsPush, rememberPush, forgetPush } from '../utils/hardRefresh.js'
import { today } from '../utils/dateUtils.js'
import { unsaved } from '../utils/unsaved.js'
import { pushSupported, subscribeToPush, unsubscribeFromPush, subscriptionDocId } from '../utils/push.js'

const TABS = [
  { id: 'calendar', label: 'Calendar' },
  { id: 'todo', label: 'To Do' },
  { id: 'recurring', label: 'Recurring' },
  { id: 'notes', label: 'Notes' },
  { id: 'projects', label: 'Projects' },
]

function useNow() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60000)
    return () => clearInterval(id)
  }, [])
  return now
}

function formatClock(date) {
  const mm   = String(date.getMonth() + 1).padStart(2, '0')
  const dd   = String(date.getDate()).padStart(2, '0')
  const yy   = String(date.getFullYear()).slice(2)
  const h    = date.getHours()
  const min  = String(date.getMinutes()).padStart(2, '0')
  const ampm = h >= 12 ? 'PM' : 'AM'
  const h12  = h % 12 || 12
  return { date: `${mm}/${dd}/${yy}`, time: `${h12}:${min} ${ampm}` }
}

// Subscribes this device to push and saves the subscription. False if unavailable.
async function savePushSubscription(uid) {
  const subscription = await subscribeToPush()
  if (!subscription) return false
  rememberPush()
  await setDoc(
    doc(db, 'users', uid, 'pushSubscriptions', subscriptionDocId(subscription.endpoint)),
    { ...subscription, createdAt: new Date().toISOString() }
  )
  return true
}

// Stops notifications and clears the icon badge on this device. Never blocks
// signing out: offline, the delete would otherwise wait for a connection.
async function silenceDevice(uid) {
  forgetPush()
  try {
    navigator.clearAppBadge?.()?.catch?.(() => {})
    await unsubscribeFromPush(endpoint => Promise.race([
      deleteDoc(doc(db, 'users', uid, 'pushSubscriptions', subscriptionDocId(endpoint))).catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 2000)),
    ]))
  } catch (err) {
    console.error('Could not cancel push:', err)
  }
}

export default function Header() {
  const { state, dispatch } = useApp()
  const { user, logOut } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmingRefresh, setConfirmingRefresh] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const menuRef = useRef(null)
  const now = useNow()
  const clock = formatClock(now)

  useEffect(() => {
    if (!menuOpen) return
    const handler = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [menuOpen])

  const unreadNotes = state.notes.filter(n => n.unread).length
  const onNotes = state.currentPage === 'notes'

  // Looking at the Notes page counts as reading whatever arrives while it's open,
  // but a tab in the background is not being looked at.
  useEffect(() => {
    if (!onNotes || !unreadNotes) return
    const markRead = () => {
      if (document.visibilityState === 'visible') dispatch({ type: 'MARK_NOTES_READ' })
    }
    markRead()
    document.addEventListener('visibilitychange', markRead)
    return () => document.removeEventListener('visibilitychange', markRead)
  }, [onNotes, unreadNotes, dispatch])

  // iOS only honours the icon badge once notification permission is granted,
  // and push needs it too — one button covers both.
  const [notifPerm, setNotifPerm] = useState(() =>
    'Notification' in window ? Notification.permission : 'unsupported')

  // Permission and an actual push subscription are separate things — someone
  // who already granted permission for the icon badge, before push existed,
  // would otherwise never see this button again even though they still have
  // no subscription. Checked once per mount; enableNotifications() flips it
  // locally on success so the button hides immediately, no reload needed.
  const [pushSubscribed, setPushSubscribed] = useState(false)
  const uid = user?.uid
  useEffect(() => {
    if (!pushSupported()) return
    navigator.serviceWorker.ready
      .then(reg => reg.pushManager.getSubscription())
      .then(async sub => {
        setPushSubscribed(!!sub)
        // Saved again on every launch, because either end can lose it: Refresh
        // App or the browser cancels it, and the server drops one that failed.
        if (uid && (sub || wantsPush()) && Notification.permission === 'granted') {
          if (await savePushSubscription(uid)) setPushSubscribed(true)
        }
      })
      .catch(() => {})
  }, [uid])

  // A reminder was tapped while the app was open (see public/push-sw.js).
  useEffect(() => {
    const onMessage = (e) => {
      if (e.data?.type === 'open-today' && !unsaved()) dispatch({ type: 'NAVIGATE_DATE', dateStr: today() })
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage)
  }, [dispatch])

  const canEnableNotifications =
    notifPerm !== 'denied' && !pushSubscribed && ('setAppBadge' in navigator || pushSupported())

  async function enableNotifications() {
    setMenuOpen(false)
    let perm
    try { perm = await Notification.requestPermission() } catch { return }
    setNotifPerm(perm)
    if (perm !== 'granted' || !pushSupported() || !user) return
    try {
      if (await savePushSubscription(user.uid)) setPushSubscribed(true)
    } catch (err) {
      console.error('Push subscription failed:', err)
    }
  }

  async function signOutHere() {
    setMenuOpen(false)
    if (uid) await silenceDevice(uid)
    logOut()
  }

  async function refreshApp() {
    if (!(await hardRefresh())) setRefreshFailed(true)
  }

  // Home-screen icon badge (PWA). Unsupported browsers just skip it.
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return
    const p = unreadNotes > 0 ? navigator.setAppBadge(unreadNotes) : navigator.clearAppBadge()
    p?.catch?.(() => {})
  }, [unreadNotes, notifPerm])

  const initials = user?.email ? user.email[0].toUpperCase() : '?'

  return (
    <header className="header">
      <span className="header-brand">Planner</span>
      <nav className="header-nav">
        {TABS.map(tab => (
          <button
            key={tab.id}
            data-tab={tab.id}
            className={`header-tab${state.currentPage === tab.id ? ' active' : ''}`}
            onClick={() => dispatch({ type: 'NAVIGATE_PAGE', page: tab.id })}
          >
            {tab.label}
            {tab.id === 'notes' && unreadNotes > 0 && (
              <span className="header-tab-badge" aria-label={`${unreadNotes} new notes`}>{unreadNotes}</span>
            )}
          </button>
        ))}
      </nav>
      <div className="header-user" ref={menuRef}>
        <div className="header-clock">
          <span className="header-clock-date">{clock.date}</span>
          <span className="header-clock-time">{clock.time}</span>
        </div>
        <button
          className={`header-avatar${menuOpen ? ' open' : ''}`}
          onClick={() => setMenuOpen(o => !o)}
          title={user?.email}
        >
          {initials}
        </button>
        {menuOpen && (
          <div className="header-dropdown">
            {user?.email && (
              <div className="header-dropdown-email">{user.email}</div>
            )}
            {canEnableNotifications && (
              <>
                <div className="header-dropdown-divider" />
                <button className="header-dropdown-item" onClick={enableNotifications}>
                  Enable notifications
                </button>
              </>
            )}
            <div className="header-dropdown-divider" />
            <button
              className="header-dropdown-item"
              onClick={() => { setRefreshFailed(false); setConfirmingRefresh(true); setMenuOpen(false) }}
            >
              Refresh App
            </button>
            <div className="header-dropdown-divider" />
            <button
              className="header-dropdown-item"
              onClick={signOutHere}
            >
              Sign Out
            </button>
          </div>
        )}
      </div>
      {confirmingRefresh && (
        <ConfirmDialog
          title="Refresh app"
          message="Clear the app cache and reload?"
          detail={refreshFailed ? REFRESH_OFFLINE : 'Your data is safe — this only clears files stored on this device.'}
          confirmLabel="Refresh"
          onConfirm={refreshApp}
          onCancel={() => setConfirmingRefresh(false)}
        />
      )}
    </header>
  )
}
