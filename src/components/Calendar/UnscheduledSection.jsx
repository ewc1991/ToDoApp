import React, { useState, useEffect, useRef, useMemo } from 'react'
import { useApp } from '../../store/AppContext.jsx'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useDroppable } from '@dnd-kit/core'
import { shouldIgnoreHotkey } from '../../utils/hotkeys.js'
import { groupUnscheduled, sortableOrder, byPriority, isHighPriority } from '../../utils/taskUtils.js'
import ToDoPopup from '../Popups/ToDoPopup.jsx'

function CheckIcon() {
  return (
    <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M1.5 5l3 3 4-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function SortableTask({ task, onEdit, onSchedule, dueFlash }) {
  const { dispatch } = useApp()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`task-item${task.completed ? ' completed' : ''}${isHighPriority(task) ? ' high-priority' : ''}${dueFlash ? ' due-flash' : ''}`}
    >
      <span className="drag-handle" {...listeners} {...attributes} title="Drag to schedule">⠿</span>
      <button
        type="button"
        role="checkbox"
        aria-checked={task.completed}
        aria-label={`Mark "${task.title}" ${task.completed ? 'incomplete' : 'complete'}`}
        className={`task-check${task.completed ? ' checked' : ''}`}
        onClick={e => { e.stopPropagation(); dispatch({ type: 'TOGGLE_TASK_COMPLETE', id: task.id }) }}
      >
        <CheckIcon />
      </button>
      <button type="button" className="task-content" onClick={() => onEdit(task.id)}>
        <div className="task-title">{task.title}</div>
        {task.notes && <div className="task-notes">{task.notes}</div>}
        {isHighPriority(task) && (
          <div className="task-meta"><span className="task-badge priority">⚑ High</span></div>
        )}
      </button>
      {onSchedule && (
        <button
          type="button"
          className="task-schedule-btn"
          aria-label={`Schedule "${task.title}"`}
          title="Schedule this task"
          onClick={e => { e.stopPropagation(); onSchedule(task) }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    </div>
  )
}

function StaticTask({ task, onEdit, onSchedule }) {
  const { dispatch } = useApp()
  return (
    <div className={`task-item static-task${task.completed ? ' completed' : ''}${isHighPriority(task) ? ' high-priority' : ''}`}>
      <button
        type="button"
        role="checkbox"
        aria-checked={task.completed}
        aria-label={`Mark "${task.title}" ${task.completed ? 'incomplete' : 'complete'}`}
        className={`task-check${task.completed ? ' checked' : ''}`}
        onClick={e => { e.stopPropagation(); dispatch({ type: 'TOGGLE_TASK_COMPLETE', id: task.id }) }}
      >
        <CheckIcon />
      </button>
      <button type="button" className="task-content" onClick={() => onEdit(task.id)}>
        <div className="task-title">{task.title}</div>
        {task.notes && <div className="task-notes">{task.notes}</div>}
        {isHighPriority(task) && (
          <div className="task-meta"><span className="task-badge priority">⚑ High</span></div>
        )}
      </button>
      {onSchedule && (
        <button
          type="button"
          className="task-schedule-btn"
          aria-label={`Schedule "${task.title}"`}
          title="Schedule this task"
          onClick={e => { e.stopPropagation(); onSchedule(task) }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    </div>
  )
}

export default function UnscheduledSection({ tasks, backlogTasks = [], date, activeId, width, onSchedule }) {
  const { dispatch } = useApp()
  const [editId, setEditId] = useState(null)
  const [showAdd, setShowAdd] = useState(false)
  const [inlineTitle, setInlineTitle] = useState('')
  const inlineRef = useRef(null)
  const cancelledRef = useRef(false)

  // Every group puts flagged tasks on top. DayPlanner derives its drag list from
  // the same helpers, so what is dragged lines up with what is rendered.
  const groups = useMemo(() => groupUnscheduled(tasks), [tasks])
  const sortable = useMemo(() => sortableOrder(groups), [groups])
  const orderedBacklog = useMemo(() => byPriority(backlogTasks), [backlogTasks])
  const pendingCount = sortable.length + backlogTasks.length

  // Keyboard shortcut: 'n' opens inline add
  useEffect(() => {
    const handler = (e) => {
      if (shouldIgnoreHotkey(e)) return
      if (e.key === 'n') {
        e.preventDefault()
        setShowAdd(true)
        setTimeout(() => inlineRef.current?.focus(), 30)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  useEffect(() => {
    if (!showAdd) return
    // Escape removes the box without a blur event, so the mark is still set.
    cancelledRef.current = false
    setTimeout(() => inlineRef.current?.focus(), 30)
  }, [showAdd])

  const handleInlineAdd = () => {
    if (cancelledRef.current) { cancelledRef.current = false; return }
    if (inlineTitle.trim()) {
      dispatch({ type: 'ADD_TASK', title: inlineTitle.trim(), notes: '', assignedDate: date })
      setInlineTitle('')
    }
    setShowAdd(false)
  }

  const handleInlineKey = (e) => {
    if (e.key === 'Enter') handleInlineAdd()
    if (e.key === 'Escape') { cancelledRef.current = true; setShowAdd(false); setInlineTitle('') }
  }

  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: 'unscheduled-droppable' })

  return (
    <section className="unscheduled-section" style={width != null ? { width, minWidth: width } : undefined}>
      <div className="section-header">
        <div className="section-header-left">
          <span className="section-title">Unscheduled</span>
          {pendingCount > 0 && <span className="unscheduled-count">{pendingCount}</span>}
        </div>
        <div className="section-actions">
          <button
            className="add-btn"
            title="Add task (N)"
            onClick={() => { setShowAdd(true) }}
          >+</button>
        </div>
      </div>

      <div
        ref={setDropRef}
        className={`unscheduled-list${isOver && activeId ? ' drag-over' : ''}`}
      >
        {/* One context spanning both date groups: dnd-kit's item order has to
            match the rendered order, and the group labels sit between them. */}
        <SortableContext items={sortable.map(t => t.id)} strategy={verticalListSortingStrategy}>
          {(groups.due.incomplete.length > 0 || groups.due.completed.length > 0
            || (tasks.length === 0 && backlogTasks.length > 0)) && (
            <div className="task-group-label">
              Due Today
              {groups.due.incomplete.length > 0 && <span className="due-today-flash" />}
            </div>
          )}
          {/* Keyed on the date so opening a different day replays the shake
              once, the same way a freshly mounted element always does —
              no timer or extra state needed to turn it back off. */}
          <div key={date} className={groups.due.incomplete.length > 0 ? 'due-today-shake' : undefined}>
            {groups.due.incomplete.map(task => (
              <SortableTask key={task.id} task={task} onEdit={setEditId} onSchedule={onSchedule} dueFlash />
            ))}
          </div>
          {groups.due.completed.map(task => (
            <StaticTask key={task.id} task={task} onEdit={setEditId} onSchedule={onSchedule} />
          ))}

          {tasks.length === 0 && backlogTasks.length > 0 && !showAdd && (
            <div className="task-group-empty">Nothing assigned for today.</div>
          )}

          {backlogTasks.length > 0 && (
            <>
              <div className="task-group-label task-group-label--todo">To Do</div>
              {orderedBacklog.map(task => (
                <StaticTask key={task.id} task={task} onEdit={setEditId} onSchedule={onSchedule} />
              ))}
            </>
          )}

          {(groups.recurring.incomplete.length > 0 || groups.recurring.completed.length > 0) && (
            <div className="task-group-label task-group-label--recurring">Recurring</div>
          )}
          {groups.recurring.incomplete.map(task => (
            <SortableTask key={task.id} task={task} onEdit={setEditId} onSchedule={onSchedule} />
          ))}
          {groups.recurring.completed.map(task => (
            <StaticTask key={task.id} task={task} onEdit={setEditId} onSchedule={onSchedule} />
          ))}
        </SortableContext>

        {tasks.length === 0 && backlogTasks.length === 0 && !showAdd && (
          <div className="empty-state">
            <div className="empty-state-icon">☑</div>
            Nothing here yet.<br />
            Press <strong>N</strong> or tap <strong>+</strong> to add a task,<br />or drag a block from the time area.
          </div>
        )}

        {showAdd && (
          <div className="inline-add">
            <div className="inline-add-form">
              <input
                ref={inlineRef}
                className="inline-add-input"
                placeholder="Task title, Enter to save…"
                value={inlineTitle}
                onChange={e => setInlineTitle(e.target.value)}
                onKeyDown={handleInlineKey}
                onBlur={handleInlineAdd}
              />
            </div>
            <div className="inline-add-hint">Enter to save · Esc to cancel</div>
          </div>
        )}
      </div>

      {editId && (
        <ToDoPopup taskId={editId} date={date} onClose={() => setEditId(null)} />
      )}
    </section>
  )
}
