import React from 'react'

// Sits before the title so an item with notes is recognisable even when the
// block is too short to show them, or the title is cut off.
export default function NotesMark({ notes }) {
  if (!notes?.trim()) return null
  return (
    <span className="notes-mark" role="img" aria-label="Has notes" title="Has notes">
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <path d="M3 3.5h6M3 6h6M3 8.5h3.5" />
      </svg>
    </span>
  )
}
