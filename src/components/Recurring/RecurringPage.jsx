import React, { useState, useEffect, useMemo } from 'react'
import { useApp } from '../../store/AppContext.jsx'
import { shouldIgnoreHotkey } from '../../utils/hotkeys.js'
import { formatShortDate } from '../../utils/dateUtils.js'
import { anchorOf } from '../../utils/recurringUtils.js'
import RecurringPopup from '../Popups/RecurringPopup.jsx'

const RECUR_LABELS = {
  daily: 'Every day',
  weekdays: 'Mon – Fri',
  weekends: 'Sat & Sun',
  weekly: 'Weekly',
  biweekly: 'Every 2 weeks',
  monthly: 'Monthly',
}

const DAY_SHORT  = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
const OCC_LABELS = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', '-1': 'Last' }

function monthlyDayLabel(tmpl) {
  if (tmpl.monthlyMode === 'dayOfWeek' && tmpl.dayOfWeek != null) {
    const occ = OCC_LABELS[tmpl.monthlyWeekOccurrence] ?? `${tmpl.monthlyWeekOccurrence}th`
    return `the ${occ} ${DAY_SHORT[tmpl.dayOfWeek]}`
  }
  return tmpl.dayOfMonth ? `day ${tmpl.dayOfMonth}` : null
}

// Intervals longer than one period are counted from an anchor — the start date
// if one was given, otherwise the day the template was created. Two entries can
// read identically and still fire on alternating weeks, so name the anchor.
function anchorLabel(tmpl) {
  const anchor = anchorOf(tmpl)
  return anchor ? ' from ' + formatShortDate(anchor) : ''
}

function scheduleLabel(tmpl) {
  if (tmpl.recurrenceType === 'custom') {
    const n    = tmpl.customInterval ?? 1
    const unit = tmpl.customUnit ?? 'weeks'
    const base = `Every ${n} ${n === 1 ? unit.replace(/s$/, '') : unit}`
    const anchor = n > 1 ? anchorLabel(tmpl) : ''
    if (unit === 'weeks' && tmpl.dayOfWeek != null) return `${base} on ${DAY_SHORT[tmpl.dayOfWeek]}${anchor}`
    const dayLbl = monthlyDayLabel(tmpl)
    return dayLbl ? `${base} on ${dayLbl}${anchor}` : base + anchor
  }
  const base = RECUR_LABELS[tmpl.recurrenceType] || tmpl.recurrenceType
  if ((tmpl.recurrenceType === 'weekly' || tmpl.recurrenceType === 'biweekly') && tmpl.dayOfWeek != null) {
    // Biweekly is anchored the same way, so it is ambiguous in the same way.
    const anchor = tmpl.recurrenceType === 'biweekly' ? anchorLabel(tmpl) : ''
    return `${base} on ${DAY_SHORT[tmpl.dayOfWeek]}${anchor}`
  }
  if (tmpl.recurrenceType === 'monthly') {
    const dayLbl = monthlyDayLabel(tmpl)
    return dayLbl ? `${base} on ${dayLbl}` : base
  }
  return base
}

export default function RecurringPage() {
  const { state } = useApp()
  const [editId, setEditId] = useState(null)
  const [showNew, setShowNew] = useState(false)

  useEffect(() => {
    const handler = (e) => {
      if (shouldIgnoreHotkey(e)) return
      if (e.key === 'n') { e.preventDefault(); setShowNew(true) }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const templates = useMemo(() =>
    [...state.recurringTemplates].sort((a, b) =>
      a.recurrenceType.localeCompare(b.recurrenceType) || a.title.localeCompare(b.title)
    ),
    [state.recurringTemplates]
  )

  return (
    <div className="recurring-page page">
      <div className="recurring-toolbar">
        <span className="recurring-toolbar-title">Recurring Tasks</span>
        <button className="add-btn" title="New recurring task (N)" onClick={() => setShowNew(true)}>+</button>
      </div>

      <div className="recurring-list">
        {templates.length === 0 && (
          <div className="empty-state" style={{ marginTop: 48 }}>
            <div className="empty-state-icon">🔁</div>
            No recurring tasks yet.<br />Press <strong>N</strong> or <strong>+</strong> to create one.
          </div>
        )}
        {templates.map(tmpl => (
          <button key={tmpl.id} type="button" className="recurring-item" onClick={() => setEditId(tmpl.id)}>
            <div className="recurring-icon">↺</div>
            <div className="recurring-info">
              <div className="recurring-title">{tmpl.title}</div>
              <div className="recurring-schedule">{scheduleLabel(tmpl)}</div>
              {tmpl.notes && <div className="task-notes" style={{ marginTop: 2 }}>{tmpl.notes}</div>}
            </div>
          </button>
        ))}
      </div>

      {(editId || showNew) && (
        <RecurringPopup
          templateId={editId}
          onClose={() => { setEditId(null); setShowNew(false) }}
        />
      )}
    </div>
  )
}
