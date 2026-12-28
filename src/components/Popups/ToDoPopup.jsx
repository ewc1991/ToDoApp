import React, { useState, useEffect, useRef } from 'react'
import Modal from './Modal.jsx'
import ConfirmDialog from './ConfirmDialog.jsx'
import { useApp } from '../../store/AppContext.jsx'
import { changedFields } from '../../utils/records.js'
import { isHighPriority } from '../../utils/taskUtils.js'

export default function ToDoPopup({ taskId, date, onClose }) {
  const { state, dispatch } = useApp()
  const existing = taskId ? state.tasks.find(t => t.id === taskId) : null

  const [title, setTitle] = useState(existing?.title || '')
  const [notes, setNotes] = useState(existing?.notes || '')
  const [assignedDate, setAssignedDate] = useState(existing?.assignedDate || date || '')
  const [priority, setPriority] = useState(isHighPriority(existing) ? 'high' : null)
  // The stored date, not the day filled in for an undated task, so that saving
  // stores the day shown.
  const [initial] = useState({ title, notes, assignedDate: existing?.assignedDate || null, priority })
  const titleRef = useRef(null)
  const [confirming, setConfirming] = useState(false)

  // Deleted somewhere else (another device, or Claude) while open here.
  const gone = Boolean(taskId) && !existing
  useEffect(() => { if (gone) onClose() }, [gone, onClose])

  useEffect(() => { setTimeout(() => titleRef.current?.focus(), 50) }, [])

  const handleSave = () => {
    if (!title.trim()) return
    if (existing) {
      // Only what was edited, so a change made elsewhere meanwhile is kept.
      const updates = changedFields(initial,
        { title: title.trim(), notes, assignedDate: assignedDate || null, priority })
      // A recurring item with no date appears on no page; make it an ordinary to-do.
      if (existing.recurringTemplateId && updates.assignedDate === null) updates.recurringTemplateId = null
      if (Object.keys(updates).length) dispatch({ type: 'UPDATE_TASK', id: existing.id, updates })
    } else {
      dispatch({ type: 'ADD_TASK', title: title.trim(), notes, assignedDate: assignedDate || null, priority })
    }
    onClose()
  }

  const confirmDelete = () => {
    dispatch({ type: 'DELETE_TASK', id: existing.id })
    onClose()
  }

  const handleKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && e.target.tagName !== 'TEXTAREA') {
      e.preventDefault(); handleSave()
    }
  }

  if (gone) return null

  return (
    <>
    <Modal
      title={existing ? 'Edit Task' : 'New Task'}
      onClose={onClose}
      footer={
        <>
          {existing && <button className="btn btn-danger" onClick={() => setConfirming(true)}>Delete</button>}
          <div style={{ flex: 1 }} />
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSave}>Save</button>
        </>
      }
    >
      <div className="form-group" onKeyDown={handleKey}>
        <label className="form-label" htmlFor="task-title">Title</label>
        <input id="task-title" ref={titleRef} className="form-input" placeholder="Task title" value={title} onChange={e => setTitle(e.target.value)} />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="task-notes">Notes</label>
        <textarea id="task-notes" className="form-input" placeholder="Optional notes…" value={notes} onChange={e => setNotes(e.target.value)} rows={3} />
      </div>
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
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="task-date">Date <span style={{ fontWeight: 400, color: 'var(--text-4)' }}>(optional)</span></label>
        <input id="task-date" type="date" className="form-input" value={assignedDate} onChange={e => setAssignedDate(e.target.value)} />
      </div>
    </Modal>
    {confirming && (
      <ConfirmDialog
        title="Delete task"
        message={`Delete "${existing.title}"?`}
        detail={"This cannot be undone."}
        onConfirm={confirmDelete}
        onCancel={() => setConfirming(false)}
      />
    )}
    </>
  )
}
