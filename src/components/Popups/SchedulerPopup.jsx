import React, { useState, useEffect, useRef } from 'react'
import Modal from './Modal.jsx'
import ConfirmDialog from './ConfirmDialog.jsx'
import MicIcon from '../MicIcon.jsx'
import { useApp } from '../../store/AppContext.jsx'
import { getNearestHalfHour, endAfter, minutesToTime, timeToMinutes, blockEndMinutes, isAllDay, LAST_MINUTE } from '../../utils/timeUtils.js'
import { changedFields } from '../../utils/records.js'
import { useSpeechInput, appendTranscript } from '../../utils/useSpeechInput.js'

export default function SchedulerPopup({ date, blockId, prefill, onClose }) {
  const { state, dispatch } = useApp()
  const existing = blockId ? state.scheduledBlocks.find(b => b.id === blockId) : null

  const [allDay, setAllDay] = useState(existing ? isAllDay(existing) : Boolean(prefill?.allDay))

  const defaultStart = existing?.startTime || prefill?.startTime || getNearestHalfHour()
  // A block saved with a broken end reads as end-of-day; show that as a real
  // time so it can be edited back into shape.
  const defaultEnd = existing && !isAllDay(existing)
    ? minutesToTime(Math.min(LAST_MINUTE, blockEndMinutes(existing)))
    : (prefill?.endTime || endAfter(defaultStart))

  const [title, setTitle] = useState(existing?.title || prefill?.title || '')
  const [notes, setNotes] = useState(existing?.notes || prefill?.notes || '')
  const [startTime, setStartTime] = useState(defaultStart)
  const [endTime, setEndTime] = useState(defaultEnd)
  const [blockDate, setBlockDate] = useState(existing?.date || date)
  const [initial] = useState({ title, notes, date: blockDate })
  const [initialWhen] = useState({ allDay, startTime, endTime })
  const titleRef = useRef(null)
  const [confirming, setConfirming] = useState(false)

  // Deleted somewhere else (another device, or Claude) while open here.
  const gone = Boolean(blockId) && !existing
  useEffect(() => { if (gone) onClose() }, [gone, onClose])

  useEffect(() => { setTimeout(() => titleRef.current?.focus(), 50) }, [])

  const handleDictate = () => {
    toggleRecording()
    titleRef.current?.focus()
  }

  // Every start change resets the end to 30 minutes later; the end can still
  // be changed afterwards.
  const handleStartChange = (val) => {
    setStartTime(val)
    setEndTime(val ? endAfter(val, 30) : '')
  }

  const save = () => {
    if (gone) return
    if (!title.trim() || !blockDate) return
    if (!allDay) {
      if (!startTime || !endTime) return
      if (timeToMinutes(endTime) <= timeToMinutes(startTime)) return
    }

    if (existing) {
      // Only what was edited, so a move made elsewhere meanwhile is kept.
      const whenChanged = Object.keys(changedFields(initialWhen, { allDay, startTime, endTime })).length > 0
      const updates = {
        ...changedFields(initial, { title: title.trim(), notes, date: blockDate }),
        ...(whenChanged ? {
          allDay,
          // Nulled rather than left behind, or switching back and forth would
          // leave a stale clock on a block that no longer has a slot.
          startTime: allDay ? null : startTime,
          endTime: allDay ? null : endTime,
        } : {}),
      }
      if (Object.keys(updates).length) {
        dispatch({ type: 'UPDATE_SCHEDULED_BLOCK', id: existing.id, updates })
      }
    } else {
      dispatch({
        type: 'ADD_SCHEDULED_BLOCK',
        title: title.trim(), notes, date, allDay,
        startTime, endTime,
        todoTaskId: prefill?.todoTaskId || null,
      })
    }
    onClose()
  }

  const { recording, toggle: toggleRecording, finish: finishSpeech, cancel: cancelSpeech, error: speechError } = useSpeechInput(
    text => setTitle(prev => appendTranscript(prev, text)),
    () => save()
  )

  // Waits for the last dictated words before saving.
  const handleSave = () => finishSpeech()

  const handleCancel = () => { cancelSpeech(); onClose() }

  const confirmDelete = () => {
    cancelSpeech()
    dispatch({ type: 'DELETE_SCHEDULED_BLOCK', id: existing.id })
    onClose()
  }

  const handleKey = (e) => {
    // BUTTON is excluded so Enter on the Dictate button toggles the mic
    // instead of also saving the block.
    const tag = e.target.tagName
    if (e.key === 'Enter' && !e.shiftKey && tag !== 'TEXTAREA' && tag !== 'BUTTON') {
      e.preventDefault(); handleSave()
    }
  }

  if (gone) return null

  const timeValid = allDay || Boolean(startTime && endTime && timeToMinutes(endTime) > timeToMinutes(startTime))

  return (
    <>
    <Modal
      title={existing ? (allDay ? 'Edit All-Day Item' : 'Edit Time Block') : (allDay ? 'Add All-Day Item' : 'Schedule Task')}
      onClose={onClose}
      footer={
        <>
          {existing && <button className="btn btn-danger" onClick={() => setConfirming(true)}>Delete</button>}
          <div style={{ flex: 1 }} />
          <button className="btn btn-secondary" onClick={handleCancel}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={!timeValid || !blockDate}>Save</button>
        </>
      }
    >
      <div className="form-group" onKeyDown={handleKey}>
        <div className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <label htmlFor="block-title">Title</label>
          <button
            className={`dictate-btn${recording ? ' recording' : ''}`}
            onClick={handleDictate}
            aria-pressed={recording}
            title={recording ? 'Stop recording' : 'Dictate the title'}
            type="button"
          >
            <MicIcon size={13} />
            {recording ? 'Stop' : 'Dictate'}
          </button>
        </div>
        <input id="block-title" ref={titleRef} className="form-input" placeholder="Task title" value={title} onChange={e => setTitle(e.target.value)} />
        {recording && <span className="dictate-hint">● Listening… speak the block name</span>}
        {speechError && <span className="dictate-error">{speechError}</span>}
      </div>
      {existing && (
        <div className="form-group">
          <label className="form-label" htmlFor="block-date">Date</label>
          <input id="block-date" type="date" className="form-input" value={blockDate} onChange={e => setBlockDate(e.target.value)} />
        </div>
      )}
      <div className="form-group">
        <label className="form-label">When</label>
        <div className="priority-toggle">
          <button
            type="button"
            aria-pressed={!allDay}
            className={`recur-type-btn${!allDay ? ' active' : ''}`}
            onClick={() => setAllDay(false)}
          >At a time</button>
          <button
            type="button"
            aria-pressed={allDay}
            className={`recur-type-btn${allDay ? ' active' : ''}`}
            onClick={() => setAllDay(true)}
          >All day</button>
        </div>
      </div>
      {!allDay && (
        <div className="form-row">
          <div className="form-group">
            <label className="form-label" htmlFor="block-start-time">Start Time</label>
            <input id="block-start-time" type="time" className="form-input" value={startTime} onChange={e => handleStartChange(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="block-end-time">End Time</label>
            <input id="block-end-time" type="time" className="form-input" value={endTime} onChange={e => setEndTime(e.target.value)} />
            {!timeValid && startTime && endTime && (
              <span style={{ fontSize: 16, color: 'var(--red)' }}>End must be after start</span>
            )}
          </div>
        </div>
      )}
      <div className="form-group">
        <label className="form-label" htmlFor="block-notes">Notes</label>
        <textarea id="block-notes" className="form-input" placeholder="Optional notes…" value={notes} onChange={e => setNotes(e.target.value)} rows={3} />
      </div>
    </Modal>
    {confirming && (
      <ConfirmDialog
        title="Delete time block"
        message={`Delete ${allDay ? 'the all-day item' : 'the time block'} "${existing.title}"?`}
        detail={"This cannot be undone."}
        onConfirm={confirmDelete}
        onCancel={() => setConfirming(false)}
      />
    )}
    </>
  )
}
