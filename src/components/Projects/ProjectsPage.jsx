import React, { useState, useMemo, useCallback } from 'react'
import { useApp } from '../../store/AppContext.jsx'
import { childFolders, folderPath, descendantIds, parentIdOf } from '../../utils/projectUtils.js'
import NoteBoard from '../Notes/NoteBoard.jsx'
import NoteModal from '../Notes/NoteModal.jsx'
import ContextMenu from '../Popups/ContextMenu.jsx'
import ConfirmDialog from '../Popups/ConfirmDialog.jsx'
import FolderList from './FolderList.jsx'
import FolderModal from './FolderModal.jsx'

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// Folders (nested to any depth) for filing notes away from the Notes tab.
// The top level holds only folders; a folder holds subfolders and notes.
export default function ProjectsPage() {
  const { state, dispatch } = useApp()
  const { projects, notes } = state

  // A folder deleted on another device drops the view back to the top level.
  const current = projects.find(p => p.id === state.currentProjectId) || null
  const currentId = current?.id ?? null
  const path = useMemo(() => (current ? folderPath(projects, current.id) : []), [projects, current])
  const subfolders = useMemo(() => childFolders(projects, currentId), [projects, currentId])
  const folderNotes = useMemo(
    () => (currentId ? notes.filter(n => n.projectId === currentId) : []),
    [notes, currentId]
  )

  const [editing, setEditing] = useState(null) // { folder?, parentId? } for FolderModal
  const [menu, setMenu] = useState(null)       // { folder, x, y }
  const [deleting, setDeleting] = useState(null)
  const [noteId, setNoteId] = useState(null)   // the note open for editing
  const closeNote = useCallback(() => setNoteId(null), [])
  const closeMenu = useCallback(() => setMenu(null), [])

  const open = (id) => dispatch({ type: 'OPEN_PROJECT', id })

  const deleteSummary = (folder) => {
    const ids = descendantIds(projects, folder.id)
    const subCount = ids.size - 1
    const noteCount = notes.filter(n => ids.has(n.projectId)).length
    const parts = []
    if (subCount) parts.push(`Its ${plural(subCount, 'subfolder')} will be deleted too.`)
    parts.push(noteCount
      ? `${plural(noteCount, 'note')} inside will move back to Notes.`
      : 'There are no notes inside.')
    return parts.join(' ')
  }

  const folders = subfolders.length > 0 && (
    <FolderList
      folders={subfolders}
      onOpen={open}
      onMenu={(folder, x, y) => setMenu({ folder, x, y })}
    />
  )

  return (
    <div className="notes-page projects-page page">
      <div className="notes-toolbar projects-toolbar">
        {current && (
          <button
            type="button"
            className="projects-back"
            onClick={() => open(parentIdOf(projects, current))}
            aria-label="Up one folder"
            title="Up one folder"
          >‹</button>
        )}
        <div className="projects-heading">
          {current && (
            <nav className="projects-crumbs" aria-label="Folder path">
              <button type="button" onClick={() => open(null)}>Projects</button>
              {path.slice(0, -1).map(p => (
                <React.Fragment key={p.id}>
                  <span aria-hidden="true">/</span>
                  <button type="button" onClick={() => open(p.id)}>{p.name}</button>
                </React.Fragment>
              ))}
            </nav>
          )}
          <span className={`notes-toolbar-title projects-title${current ? ' folder-name' : ''}`}>{current ? current.name : 'Projects'}</span>
        </div>
        <button
          type="button"
          className="btn btn-secondary projects-new-btn"
          onClick={() => setEditing({ parentId: currentId })}
        >
          + {current ? 'Subfolder' : 'Folder'}
        </button>
      </div>

      {current ? (
        <NoteBoard
          key={current.id}
          notes={folderNotes}
          projectId={current.id}
          onOpenNote={setNoteId}
          emptyText={subfolders.length ? null : 'This folder is empty. Add a note above, or make a subfolder.'}
        >
          {folders}
        </NoteBoard>
      ) : (
        <div className="notes-scroll">
          {folders || (
            <div className="empty-state" style={{ marginTop: 48 }}>
              <div className="empty-state-icon">📁</div>
              Make a folder to keep notes for a project together.<br />
              Folders can hold notes and other folders.
            </div>
          )}
        </div>
      )}

      {noteId && <NoteModal noteId={noteId} onClose={closeNote} />}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            { label: 'Open', onSelect: () => open(menu.folder.id) },
            { label: 'Rename or move…', onSelect: () => setEditing({ folder: menu.folder }) },
            { label: 'New subfolder…', onSelect: () => setEditing({ parentId: menu.folder.id }) },
            { label: 'Delete folder', danger: true, onSelect: () => setDeleting(menu.folder) },
          ]}
          onClose={closeMenu}
        />
      )}

      {editing && (
        <FolderModal
          folder={editing.folder}
          parentId={editing.parentId}
          onClose={() => setEditing(null)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete folder"
          message={`Delete “${deleting.name}”?`}
          detail={deleteSummary(deleting)}
          confirmLabel="Delete"
          onConfirm={() => {
            dispatch({ type: 'DELETE_PROJECT', id: deleting.id })
            setDeleting(null)
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  )
}
