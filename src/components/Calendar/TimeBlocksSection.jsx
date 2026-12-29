import React, { useRef, useEffect, useState, useMemo, useCallback } from 'react'
import { useApp } from '../../store/AppContext.jsx'
import { useDroppable, useDraggable } from '@dnd-kit/core'
import { HOUR_HEIGHT, LAST_MINUTE, layoutBlocks, timeToMinutes, formatSlot, minutesToTime, blockEndMinutes, isAllDay } from '../../utils/timeUtils.js'
import SchedulerPopup from '../Popups/SchedulerPopup.jsx'
import NotesMark from './NotesMark.jsx'
import ContextMenu from '../Popups/ContextMenu.jsx'
import { blockMenuItems } from './blockMenuItems.js'
import { today as getToday } from '../../utils/dateUtils.js'
import { shouldIgnoreHotkey } from '../../utils/hotkeys.js'
import { isHighPriority } from '../../utils/taskUtils.js'

const ALL_SLOTS     = Array.from({ length: 48 }, (_, i) => i * 30)
const DEFAULT_START =  7 * 60  // 7 AM
const DEFAULT_END   = 19 * 60  // 7 PM
const floorTo30     = (mins) => Math.floor(mins / 30) * 30
const BLOCKS_LEFT   = 72       // px: gutter for time labels (matches CSS)

function CheckIcon() {
  return (
    <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M1.5 5l3 3 4-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

// Live-tracked so rotating a tablet or switching input mode re-enables block dragging.
function useCoarsePointer() {
  const [coarse, setCoarse] = useState(() => window.matchMedia('(pointer: coarse)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)')
    const onChange = (e) => setCoarse(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return coarse
}

// Shared with the week view, which lays out seven columns of these.
export function ScheduledBlock({ block, startOffset, onEdit, onMenu, flagged }) {
  const { dispatch } = useApp()
  const isMobile = useCoarsePointer()
  // End time while a resize drag is in flight; null when not resizing.
  // Kept local so the drag doesn't write to Firestore on every pointer move.
  const [draftEndTime, setDraftEndTime] = useState(null)
  const { attributes, listeners, setNodeRef, isDragging, transform } = useDraggable({
    id: `block-${block.id}`,
    data: { type: 'scheduled-block', blockId: block.id },
  })
  // Touch can't distinguish "drag the block" from "scroll the day" on a press
  // anywhere in it, so on mobile only a dedicated handle starts the drag; the
  // rest of the block stays tappable (edit) and swipeable (scroll) as normal.
  const dragProps = isMobile ? {} : { ...attributes, ...listeners }
  // Enter and Space open the block, as they do on any button. Left to dnd-kit
  // they start an invisible keyboard drag, even when pressed on the done circle.
  if (!isMobile) {
    dragProps.onKeyDown = (e) => {
      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
      e.preventDefault()
      onEdit(block.id)
    }
  }

  const startMin = timeToMinutes(block.startTime)
  const endMin   = draftEndTime ? timeToMinutes(draftEndTime) : blockEndMinutes(block)
  const duration = Math.max(endMin - startMin, 15)

  const top    = ((startMin - startOffset) / 60) * HOUR_HEIGHT
  const height = (duration / 60) * HOUR_HEIGHT // 16px at the least, for 15 minutes
  const GUTTER = 2
  const style  = {
    position: 'absolute',
    top,
    height,
    left:  `calc(${(block.colIdx / block.numCols) * 100}% + ${GUTTER}px)`,
    width: `calc(${(1 / block.numCols) * 100}% - ${GUTTER * 2}px)`,
    opacity: isDragging ? 0.45 : 1,
    transform: transform ? `translate(${transform.x}px, ${transform.y}px)` : undefined,
    zIndex: isDragging ? 100 : 1,
    cursor: isDragging ? 'grabbing' : 'grab',
  }

  const isShort = height < 40
  const isTiny = height < 22

  const handleResizePointerDown = (e) => {
    e.stopPropagation()
    e.preventDefault()
    const startY        = e.clientY
    const origEndMin    = Math.min(LAST_MINUTE, blockEndMinutes(block))
    const blockStartMin = timeToMinutes(block.startTime)
    let latestEnd       = origEndMin
    let moved           = false
    document.body.style.cursor     = 'ns-resize'
    document.body.style.userSelect = 'none'

    // Track the drag locally and commit once on release — dispatching here would
    // write to Firestore on every pointer move (100+ writes for one gesture).
    const onPointerMove = (e) => {
      if (Math.abs(e.clientY - startY) > 4) moved = true
      const deltaMin = Math.round(((e.clientY - startY) / HOUR_HEIGHT) * 60 / 15) * 15
      latestEnd = Math.min(LAST_MINUTE, Math.max(blockStartMin + 15, origEndMin + deltaMin))
      setDraftEndTime(minutesToTime(latestEnd))
    }
    const onPointerUp = () => {
      document.body.style.cursor     = ''
      document.body.style.userSelect = ''
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      if (latestEnd !== origEndMin) {
        dispatch({
          type: 'UPDATE_SCHEDULED_BLOCK',
          id: block.id,
          updates: { endTime: minutesToTime(latestEnd) },
        })
      }
      // Any real drag, even one that snapped back to the same end time, is a
      // resize attempt rather than a tap, so the click the browser fires on
      // release must not reach anything. Where it lands depends on where the
      // pointer ends up: on the block body it would open the editor, and just
      // past the block's edge (common, since the end snaps to 15 min) it hits
      // the canvas and opens the new-block dialog. Swallow it at the window,
      // before React sees it.
      if (moved) {
        const swallowClick = (e) => { e.stopPropagation(); e.preventDefault() }
        window.addEventListener('click', swallowClick, { capture: true, once: true })
        // A drag doesn't always produce a click (touch usually won't), so don't
        // leave the listener around to eat the next real one.
        setTimeout(() => window.removeEventListener('click', swallowClick, true), 300)
      }
      setDraftEndTime(null)
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
  }

  return (
    <div
      ref={setNodeRef}
      className={`sched-block${block.completed ? ' completed' : ''}${isTiny ? ' tiny' : ''}`}
      style={style}
      onClick={e => { e.stopPropagation(); onEdit(block.id) }}
      onContextMenu={e => onMenu(e, block.id)}
      {...dragProps}
    >
      <div className="sched-block-header">
        {isMobile && (
          <span
            className="sched-block-drag-handle"
            title="Drag to move"
            onClick={e => e.stopPropagation()}
            {...attributes}
            {...listeners}
          >
            ⠿
          </span>
        )}
        <div className="sched-block-title">
          {flagged && <span className="sched-block-flag" title="High priority">⚑</span>}
          <NotesMark notes={block.notes} />
          {block.title}
        </div>
        <button
          className={`block-done-btn${block.completed ? ' checked' : ''}`}
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); dispatch({ type: 'TOGGLE_BLOCK_COMPLETE', id: block.id }) }}
        >
          <CheckIcon />
        </button>
      </div>
      {!isShort && block.notes && <div className="sched-block-notes">{block.notes}</div>}
      {/* A tap here that didn't resize falls through to the block's own click
          (edit) — on a short block this strip is most of what can be tapped. */}
      <div
        className="sched-block-resize-handle"
        onPointerDown={handleResizePointerDown}
      />
    </div>
  )
}

export default function TimeBlocksSection({ date }) {
  const { state, dispatch } = useApp()
  const [schedulerState, setSchedulerState] = useState(null)
  const [menu, setMenu] = useState(null) // { id, x, y } of an open right-click menu
  const openMenu = (e, id) => { e.preventDefault(); setMenu({ id, x: e.clientX, y: e.clientY }) }
  const closeMenu = useCallback(() => setMenu(null), [])
  const menuBlock = menu && state.scheduledBlocks.find(b => b.id === menu.id)
  const [showWholeDay, setShowWholeDay] = useState(false)
  const scrollRef = useRef(null)

  // Live current time
  const [nowMinutes, setNowMinutes] = useState(() => {
    const d = new Date(); return d.getHours() * 60 + d.getMinutes()
  })
  useEffect(() => {
    const id = setInterval(() => {
      const d = new Date(); setNowMinutes(d.getHours() * 60 + d.getMinutes())
    }, 60000)
    return () => clearInterval(id)
  }, [])

  // All-day blocks share this collection but have no place on the grid — they
  // are rendered by AllDaySection above it.
  const blocks = useMemo(
    () => state.scheduledBlocks.filter(b => b.date === date && !isAllDay(b)),
    [state.scheduledBlocks, date]
  )

  // A block carries no priority of its own — it inherits the flag from the task
  // it was promoted from, so scheduling something urgent does not hide the flag.
  const flaggedTaskIds = useMemo(
    () => new Set(state.tasks.filter(isHighPriority).map(t => t.id)),
    [state.tasks]
  )

  const isToday = date === getToday()

  // On today, completed blocks whose time has already passed are hidden (Whole
  // Day shows all).
  const displayBlocks = useMemo(() => blocks.filter(b =>
    !(isToday && !showWholeDay && b.completed && nowMinutes > blockEndMinutes(b))
  ), [blocks, showWholeDay, nowMinutes, isToday])

  // On today: start from current time. On other days: start at 7AM.
  // Always expand to include every block shown.
  const { displayStartMinutes, displayEndMinutes } = useMemo(() => {
    if (showWholeDay) return { displayStartMinutes: 0, displayEndMinutes: 1440 }
    const baseStart = isToday ? floorTo30(nowMinutes) : DEFAULT_START
    const baseEnd   = Math.max(DEFAULT_END, baseStart + 60)
    const start = displayBlocks.reduce((min, b) => Math.min(min, timeToMinutes(b.startTime)), baseStart)
    const end   = displayBlocks.reduce((max, b) => Math.max(max, blockEndMinutes(b)),   baseEnd)
    return {
      displayStartMinutes: Math.max(0, start),
      displayEndMinutes:   Math.min(1440, end),
    }
  }, [showWholeDay, displayBlocks, nowMinutes, isToday])

  const layouted     = useMemo(() => layoutBlocks(displayBlocks), [displayBlocks])
  const canvasHeight = ((displayEndMinutes - displayStartMinutes) / 60) * HOUR_HEIGHT
  const visibleSlots = ALL_SLOTS.filter(m => m >= displayStartMinutes && m <= displayEndMinutes)

  const nowTop     = ((nowMinutes - displayStartMinutes) / 60) * HOUR_HEIGHT
  const nowVisible = isToday && nowMinutes >= displayStartMinutes && nowMinutes <= displayEndMinutes

  useEffect(() => {
    if (showWholeDay) {
      const scrollTo = Math.max(0, ((nowMinutes - 0) / 60) * HOUR_HEIGHT - 180)
      scrollRef.current?.scrollTo({ top: scrollTo, behavior: 'smooth' })
    } else {
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    }
    // Intentionally keyed to showWholeDay only — including nowMinutes would yank
    // the scroll position back every minute while the user is reading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWholeDay])

  const { setNodeRef, isOver } = useDroppable({ id: 'time-blocks-droppable' })

  const openScheduler = (prefill = {}) => setSchedulerState({ prefill })
  const openEdit      = (blockId)      => setSchedulerState({ blockId })

  useEffect(() => {
    const handler = (e) => {
      if (shouldIgnoreHotkey(e)) return
      if (e.key === 't') { e.preventDefault(); openScheduler() }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const handleCanvasClick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const y = e.clientY - rect.top
    const clickedMins = displayStartMinutes + (y / HOUR_HEIGHT) * 60
    const snapped = Math.round(clickedMins / 30) * 30
    const clamped = Math.max(0, Math.min(23 * 60 + 30, snapped))
    openScheduler({ startTime: minutesToTime(clamped), endTime: minutesToTime(Math.min(LAST_MINUTE, clamped + 30)) })
  }

  return (
    <section className="time-blocks-section">
      <div className="section-header">
        <span className="section-title">Time Blocks</span>
        <div className="section-actions">
          <label className="show-completed-toggle">
            <input
              type="checkbox"
              checked={showWholeDay}
              onChange={e => setShowWholeDay(e.target.checked)}
            />
            Whole Day
          </label>
          <button className="add-btn" title="Add time block (T)" onClick={() => openScheduler()}>+</button>
        </div>
      </div>

      <div className="time-blocks-scroll" ref={scrollRef}>
        <div className="time-blocks-canvas" style={{ height: canvasHeight }} onClick={handleCanvasClick}>

          {visibleSlots.map(slotMin => {
            const isHour = slotMin % 60 === 0
            const top = ((slotMin - displayStartMinutes) / 60) * HOUR_HEIGHT
            return (
              <div key={slotMin} style={{ position: 'absolute', top, left: 0, right: 0, height: 0 }}>
                <span className={isHour ? 'slot-label hour' : 'slot-label half'}>{formatSlot(slotMin)}</span>
                <div className={isHour ? 'slot-line hour' : 'slot-line half'} />
              </div>
            )
          })}

          {nowVisible && (
            <div className="current-time-line" style={{ top: nowTop }}>
              <div className="current-time-dot" />
            </div>
          )}

          <div
            ref={setNodeRef}
            className={`time-blocks-droppable${isOver ? ' is-over' : ''}`}
            style={{ position: 'absolute', left: BLOCKS_LEFT, right: 0, top: 0, height: canvasHeight }}
          />

          <div
            className="blocks-layer"
            style={{ position: 'absolute', left: BLOCKS_LEFT, right: 0, top: 0, height: canvasHeight }}
          >
            {layouted.map(block => (
              <ScheduledBlock
                key={block.id}
                block={block}
                startOffset={displayStartMinutes}
                onEdit={openEdit}
                onMenu={openMenu}
                flagged={flaggedTaskIds.has(block.todoTaskId)}
              />
            ))}
          </div>
        </div>
      </div>

      {menuBlock && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={blockMenuItems(menuBlock, dispatch, 'Delete time block')}
          onClose={closeMenu}
        />
      )}

      {schedulerState && (
        <SchedulerPopup
          date={date}
          blockId={schedulerState.blockId}
          prefill={schedulerState.prefill}
          onClose={() => setSchedulerState(null)}
        />
      )}
    </section>
  )
}
