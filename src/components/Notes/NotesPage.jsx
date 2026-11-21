import React, { useMemo } from 'react'
import { useApp } from '../../store/AppContext.jsx'
import { inboxNotes } from '../../utils/projectUtils.js'
import NoteBoard from './NoteBoard.jsx'

// Notes that aren't filed in a project folder.
export default function NotesPage() {
  const { state } = useApp()
  const notes = useMemo(() => inboxNotes(state.notes, state.projects), [state.notes, state.projects])

  return (
    <div className="notes-page page">
      <div className="notes-toolbar">
        <span className="notes-toolbar-title">Notes</span>
      </div>
      <NoteBoard notes={notes} emptyText="Add your first note above." />
    </div>
  )
}
