import React, { useState, useEffect, useRef } from 'react'
import Modal from '../Popups/Modal.jsx'
import ConfirmDialog from '../Popups/ConfirmDialog.jsx'
import { useApp } from '../../store/AppContext.jsx'
import { noteToTask } from '../../utils/noteUtils.js'
import { endAfter, getNearestHalfHour, timeToMinutes } from '../../utils/timeUtils.js'
import { useSpeechInput, appendTranscript } from '../../utils/useSpeechInput.js'
import { folderOptions } from '../../utils/projectUtils.js'
import MicIcon from '../MicIcon.jsx'

export default function NoteModal({ noteId, onClose }) {
  const { state, dispatch } = useApp()
  const note = state.notes.find(n => n.id === noteId)

  // The edit in progress: draft is what has been typed, base the text it
  // started from. Null until the first change, and until then the live note is
  // shown, so a change made elsewhere (another device, the webhook, Claude) is
  // picked up instead of being silently overwritten on save. Typing back to the
  // original wording is still editing: the text must not change under the cursor.
  const live = note?.body ?? ''
  const [edit, setEdit] = useState(null)
  const dirty = edit !== null && edit.draft !== edit.base
  // Every edit, typed or dictated, goes through here. The first one starts from
  // the text on screen now, not the text from when the note was opened.
  const change = (fn) => setEdit(prev => {
    const from = prev ?? { draft: live, base: live }
    return { ...from, draft: fn(from.draft) }
  })
  const [date, setDate] = useState('')
  const [priority, setPriority] = useState(null)
  const [startTime, setStartTime] = useState('')
  const [endTime, setEndTime] = useState('')
  const [allDay, setAllDay] = useState(false)
  const bodyRef = useRef(null)
  const [confirming, setConfirming] = useState(false)
  // '' is the Notes tab; otherwise a project folder id.
  // null until the picker is used, so a move made elsewhere is not undone.
  const [pickedFolder, setFolder] = useState(null)
  const filed = note?.projectId && state.projects.some(p => p.id === note.projectId) ? note.projectId : ''
  const folder = pickedFolder ?? filed

  useEffect(() => { setTimeout(() => bodyRef.current?.focus(), 50) }, [])

  // Deleted elsewhere while open. Unsaved text is kept and can still be saved.
  const gone = !note
  const closeNow = gone && !edit
  useEffect(() => { if (closeNow) onClose() }, [closeNow, onClose])

  const body = edit ? edit.draft : live
  const conflict = edit !== null && !gone && live !== edit.base

  const takeIncoming = () => setEdit(null)

  const timeValid = !date || !startTime || Boolean(endTime && timeToMinutes(endTime) > timeToMinutes(startTime))
  const scheduled = Boolean(date && startTime && endTime && timeValid)
  const allDayItem = Boolean(date && allDay)

  // A time turns the note into a task *and* the block that occupies the slot,
  // linked so the planner shows it once — as the block — rather than twice.
  const convertToTask = (assignedDate, block = null) => {
    const task = noteToTask(body)
    if (!task) return
    const added = dispatch({ type: 'ADD_TASK', ...task, assignedDate, priority })
    if (block) {
      dispatch({
        type: 'ADD_SCHEDULED_BLOCK',
        title: task.title, notes: task.notes,
        date: assignedDate, ...block,
        todoTaskId: added?.task?.id || null,
      })
    }
    if (!gone) dispatch({ type: 'DELETE_NOTE', id: noteId })
    onClose()
  }

  const save = () => {
    if (date) {
      if (allDayItem) convertToTask(date, { allDay: true })
      else if (scheduled) convertToTask(date, { startTime, endTime })
      else convertToTask(date)
    } else {
      if (gone) {
        if (body.trim()) dispatch({ type: 'ADD_NOTE', body, projectId: folder || null })
      } else {
        // Only what was edited, so a change made elsewhere meanwhile is kept.
        const updates = {
          ...(dirty ? { body } : {}),
          ...(folder !== filed ? { projectId: folder || null } : {}),
        }
        if (Object.keys(updates).length) dispatch({ type: 'UPDATE_NOTE', id: noteId, updates })
      }
      onClose()
    }
  }

  const { recording, toggle: toggleRecording, finish: finishSpeech, cancel: cancelSpeech, error: speechError } = useSpeechInput(
    text => change(prev => appendTranscript(prev, text)),
    (action) => (action === 'convert' ? convertToTask(null) : save())
  )

  // Both wait for the last dictated words.
  const handleSave = () => finishSpeech('save')
  const handleConvert = () => finishSpeech('convert')

  // Every start change resets the end to 30 minutes later, so picking a start
  // alone gives a valid block. The end can still be changed afterwards.
  const handleStartChange = (val) => {
    setStartTime(val)
    setEndTime(val ? endAfter(val, 30) : '')
  }

  const useATime = () => { setAllDay(false); handleStartChange(getNearestHalfHour()) }
  const useAllDay = () => { handleStartChange(''); setAllDay(true) }
  const clearWhen = () => { handleStartChange(''); setAllDay(false) }

  const handleCancel = () => { cancelSpeech(); onClose() }

  const confirmDelete = () => {
    cancelSpeech()
    dispatch({ type: 'DELETE_NOTE', id: noteId })
    onClose()
  }

  if (closeNow) return null

  return (
    <>
    <Modal
      title="Note"
      onClose={onClose}
      footer={
        <>
          {!gone && <button className="btn btn-danger" onClick={() => setConfirming(true)}>Delete</button>}
          {/* With a date picked, the main button does this and keeps the date. */}
          {!date && (
            <button className="btn btn-convert" onClick={handleConvert} title="Create a To Do from this note">
              → To Do
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button className="btn btn-secondary" onClick={handleCancel}>Cancel</button>
          <button
            className={`btn ${date ? 'btn-convert' : 'btn-primary'}`}
            onClick={handleSave}
            disabled={!timeValid}
          >
            {scheduled ? 'Schedule' : allDayItem ? 'Add All Day' : date ? 'Add to To Do' : 'Save'}
          </button>
        </>
      }
    >
      <div className="form-group">
        <div className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <label htmlFor="note-body">Note</label>
          <button
            className={`note-modal-mic${recording ? ' recording' : ''}`}
            onClick={toggleRecording}
            aria-pressed={recording}
            type="button"
          >
            <MicIcon size={13} />
            {recording ? 'Stop' : 'Dictate'}
          </button>
        </div>
        {speechError && <span className="dictate-error">{speechError}</span>}
        {gone && (
          <div className="note-conflict">
            <span>This note was deleted somewhere else. Save to keep your text as a new note.</span>
          </div>
        )}
        {conflict && (
          <div className="note-conflict">
            <span>This note changed somewhere else while you were editing.</span>
            <button type="button" className="btn btn-secondary" onClick={takeIncoming}>
              Use the newer text
            </button>
          </div>
        )}
        <textarea
          id="note-body"
          ref={bodyRef}
          className="form-input"
          value={body}
          onChange={e => { const text = e.target.value; change(() => text) }}
          rows={7}
          placeholder="Note…"
        />
      </div>
      {state.projects.length > 0 && (
        <div className="form-group">
          <label className="form-label" htmlFor="note-folder">Folder</label>
          <select
            id="note-folder"
            className="form-input"
            value={folder}
            onChange={e => setFolder(e.target.value)}
          >
            <option value="">Notes (no folder)</option>
            {folderOptions(state.projects).map(o => (
              <option key={o.id} value={o.id}>{'   '.repeat(o.depth)}{o.name}</option>
            ))}
          </select>
        </div>
      )}
      <div className="form-group">
        <label className="form-label">Priority</label>
        <div className="priority-toggle">
          <button
            type="button"
            aria-pressed={priority !== 'high'}
            className={`recur-type-btn${priority !== 'high' ? ' active' : ''}`}
            onClick={() => setPriority(null)}
          >Normal</button>
          <button
            type="button"
            aria-pressed={priority === 'high'}
            className={`recur-type-btn priority-high-btn${priority === 'high' ? ' active' : ''}`}
            onClick={() => setPriority('high')}
          >⚑ High priority</button>
        </div>
        <span style={{ fontSize: 12, color: 'var(--text-4)', marginTop: 2 }}>
          Applies to the To Do this note becomes.
        </span>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="note-schedule-as-to-do">
          Schedule as To Do <span style={{ fontWeight: 400, color: 'var(--text-4)' }}>(optional)</span>
        </label>
        <input id="note-schedule-as-to-do"
          type="date"
          className="form-input"
          value={date}
          onChange={e => setDate(e.target.value)}
        />
        {date && !startTime && !allDay && (
          <div className="note-schedule-time-prompt">
            <span>Goes to your To Do list for that day, unscheduled.</span>
            <span className="note-schedule-actions">
              <button type="button" className="btn btn-secondary" onClick={useATime}>
                Give it a time
              </button>
              <button type="button" className="btn btn-secondary" onClick={useAllDay}>
                All day
              </button>
            </span>
          </div>
        )}
        {date && allDay && (
          <span style={{ fontSize: 12, color: 'var(--text-4)', marginTop: 4 }}>
            Sits in the All Day row for that day.
            {' '}<button type="button" className="link-btn" onClick={clearWhen}>Undo</button>
          </span>
        )}
        {date && startTime && (
          <>
            <div className="form-row" style={{ marginTop: 8 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="note-start-time">Start Time</label>
                <input id="note-start-time"
                  type="time" className="form-input" value={startTime}
                  onChange={e => handleStartChange(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="note-end-time">End Time</label>
                <input id="note-end-time"
                  type="time" className="form-input" value={endTime}
                  onChange={e => setEndTime(e.target.value)}
                />
              </div>
            </div>
            {!timeValid
              ? <span style={{ fontSize: 12, color: 'var(--red)', marginTop: 2 }}>End must be after start</span>
              : <span style={{ fontSize: 12, color: 'var(--text-4)', marginTop: 2 }}>
                  Books a time block on that day.
                  {' '}<button type="button" className="link-btn" onClick={clearWhen}>
                    Drop the time
                  </button>
                </span>}
          </>
        )}
      </div>
    </Modal>
    {confirming && !gone && (
      <ConfirmDialog
        title="Delete note"
        message={"Delete this note?"}
        detail={"This cannot be undone."}
        onConfirm={confirmDelete}
        onCancel={() => setConfirming(false)}
      />
    )}
    </>
  )
}
