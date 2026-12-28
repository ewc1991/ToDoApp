import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { useApp } from '../../store/AppContext.jsx'
import { useAuth } from '../../store/AuthContext.jsx'
import { draftKey, loadDraft, saveDraft } from '../../utils/noteDraft.js'
import { shouldIgnoreHotkey } from '../../utils/hotkeys.js'
import { noteToTask } from '../../utils/noteUtils.js'
import { useSpeechInput, appendTranscript } from '../../utils/useSpeechInput.js'
import MicIcon from '../MicIcon.jsx'
import NoteModal from './NoteModal.jsx'
import ConfirmDialog from '../Popups/ConfirmDialog.jsx'
import ContextMenu from '../Popups/ContextMenu.jsx'

function formatNoteDate(isoStr) {
  const d = new Date(isoStr)
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// The composer and card grid shared by the Notes tab and every project folder.
// notes: the notes to show (already filtered to this place). projectId: where a
// new note is filed (null for the Notes tab). children render above the cards.
// onOpenNote: opens a note in the parent instead of here, for a parent that can
// lose this board (a folder deleted elsewhere) while the note is being edited.
export default function NoteBoard({ notes: shown, projectId = null, emptyText, onOpenNote, children }) {
  const { dispatch } = useApp()
  const { user } = useAuth()
  const draft = draftKey(user?.uid, projectId)
  const [{ body: savedBody, date: savedDate }] = useState(() => loadDraft(draft))
  const [body, setBody] = useState(savedBody)
  const [date, setDate] = useState(savedDate)
  useEffect(() => saveDraft(draft, { body, date }), [draft, body, date])
  const [editId, setEditId] = useState(null)
  const [actionId, setActionId] = useState(null)
  const [menu, setMenu] = useState(null) // { id, x, y } of an open right-click menu
  const pressTimer = useRef(null)
  const longPressed = useRef(false)
  const touching = useRef(false)
  const bodyRef = useRef(null)

  const notes = useMemo(() =>
    [...shown].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    [shown]
  )

  useEffect(() => {
    const handler = (e) => {
      if (shouldIgnoreHotkey(e)) return
      if (e.key === 'n') {
        e.preventDefault()
        bodyRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // Press and hold a card to get at delete without having to open the note first.
  const startPress = (id) => {
    touching.current = true
    longPressed.current = false
    clearTimeout(pressTimer.current)
    pressTimer.current = setTimeout(() => {
      longPressed.current = true
      setActionId(id)
      navigator.vibrate?.(12)
    }, 500)
  }
  const cancelPress = () => { touching.current = false; clearTimeout(pressTimer.current) }

  // Right-click gets a one-click Delete at the cursor — a mouse is deliberate
  // enough not to need the confirmation a long press does. Android fires
  // contextmenu mid long-press too; leave that one to the press timer.
  const openMenu = (e, id) => {
    e.preventDefault()
    if (touching.current) return
    setMenu({ id, x: e.clientX, y: e.clientY })
  }
  const closeMenu = useCallback(() => setMenu(null), [])

  // A long press ends in a click too; swallow that one so the note does not
  // also open behind the sheet.
  const openNote = (id) => {
    if (longPressed.current) { longPressed.current = false; return }
    (onOpenNote ?? setEditId)(id)
  }

  useEffect(() => () => clearTimeout(pressTimer.current), [])

  const add = () => {
    const trimmed = body.trim()
    if (!trimmed) return
    if (date) {
      dispatch({ type: 'ADD_TASK', ...noteToTask(trimmed), assignedDate: date })
    } else {
      dispatch({ type: 'ADD_NOTE', body: trimmed, projectId })
    }
    setBody('')
    setDate('')
    // Also here: this can run as the page closes, when no effect follows.
    saveDraft(draft, { body: '', date: '' })
    bodyRef.current?.focus()
  }

  const { recording, toggle: toggleSpeech, finish: finishSpeech, error: speechError } = useSpeechInput(
    text => setBody(prev => appendTranscript(prev, text)),
    () => add()
  )

  // Waits for the last dictated words before saving.
  const handleAdd = () => finishSpeech()

  const handleKey = (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      handleAdd()
    }
  }

  const toggleRecording = () => {
    toggleSpeech()
    bodyRef.current?.focus()
  }

  return (
    <>
      {/* Composer — outside the scroller so it stays put while the notes scroll */}
      <div className="notes-composer" onKeyDown={handleKey}>
        <div className="notes-composer-body-row">
          <textarea
            ref={bodyRef}
            className="notes-composer-body"
            placeholder="Start typing or tap the mic to dictate…"
            value={body}
            onChange={e => setBody(e.target.value)}
            rows={3}
          />
          <button
            className={`notes-mic-btn${recording ? ' recording' : ''}`}
            onClick={toggleRecording}
            title={recording ? 'Stop recording' : 'Dictate note (uses browser speech)'}
            type="button"
          >
            <MicIcon />
          </button>
        </div>
        {speechError && <span className="dictate-error">{speechError}</span>}
        <div className="notes-composer-footer">
          <span className="notes-composer-hint">{recording ? '● Listening…' : '⌘+Enter to save'}</span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="date"
              className="notes-date-input"
              value={date}
              onChange={e => setDate(e.target.value)}
              title="Optional: schedule as To Do"
            />
            {body && (
              <button className="btn btn-secondary" onClick={() => { setBody(''); setDate(''); bodyRef.current?.focus() }}>
                Clear
              </button>
            )}
            <button
              className={`btn ${date ? 'btn-convert' : 'btn-primary'}`}
              onClick={handleAdd}
              disabled={!body.trim()}
            >
              {date ? 'Add to To Do' : 'Save Note'}
            </button>
          </div>
        </div>
      </div>

      <div className="notes-scroll">
        {children}
        {/* Notes grid */}
        {notes.length === 0 ? (
          emptyText && (
            <div className="empty-state" style={{ marginTop: 48 }}>
              <div className="empty-state-icon">📝</div>
              {emptyText}
            </div>
          )
        ) : (
          <div className="notes-grid">
            {notes.map(note => (
              <button
                key={note.id}
                type="button"
                className="note-card"
                onClick={() => openNote(note.id)}
                onTouchStart={() => startPress(note.id)}
                onTouchEnd={cancelPress}
                onTouchMove={cancelPress}
                onTouchCancel={cancelPress}
                onContextMenu={e => openMenu(e, note.id)}
              >
                {note.body && <div className="note-card-body">{note.body}</div>}
                <div className="note-card-date">{formatNoteDate(note.createdAt)}</div>
              </button>
            ))}
          </div>
        )}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[{ label: 'Delete note', danger: true, onSelect: () => dispatch({ type: 'DELETE_NOTE', id: menu.id }) }]}
          onClose={closeMenu}
        />
      )}

      {editId && (
        <NoteModal noteId={editId} onClose={() => setEditId(null)} />
      )}

      {actionId && (
        <ConfirmDialog
          title="Delete note"
          message={notes.find(n => n.id === actionId)?.body}
          detail="This cannot be undone."
          onConfirm={() => {
            dispatch({ type: 'DELETE_NOTE', id: actionId })
            setActionId(null)
          }}
          onCancel={() => setActionId(null)}
        />
      )}
    </>
  )
}
