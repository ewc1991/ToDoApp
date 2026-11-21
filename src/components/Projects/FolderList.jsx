import React from 'react'
import {
  DndContext, PointerSensor, KeyboardSensor, closestCenter, useSensor, useSensors,
} from '@dnd-kit/core'
import {
  SortableContext, useSortable, verticalListSortingStrategy, arrayMove, sortableKeyboardCoordinates,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useApp } from '../../store/AppContext.jsx'

export const FolderIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/>
  </svg>
)

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

function FolderRow({ folder, noteCount, folderCount, onOpen, onMenu }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: folder.id })

  const counts = [
    folderCount > 0 && plural(folderCount, 'folder'),
    noteCount > 0 && plural(noteCount, 'note'),
  ].filter(Boolean).join(' · ') || 'Empty'

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`folder-row${isDragging ? ' dragging' : ''}`}
      onContextMenu={e => { e.preventDefault(); onMenu(e.clientX, e.clientY) }}
    >
      <span
        className="folder-drag-handle"
        {...listeners}
        {...attributes}
        aria-label={`Drag to reorder ${folder.name}`}
        title="Drag to reorder"
      >⠿</span>
      <button type="button" className="folder-row-main" onClick={onOpen}>
        <span className="folder-row-icon"><FolderIcon /></span>
        <span className="folder-row-text">
          <span className="folder-row-name">{folder.name}</span>
          <span className="folder-row-count">{counts}</span>
        </span>
        <span className="folder-row-chevron" aria-hidden="true">›</span>
      </button>
      <button
        type="button"
        className="folder-row-more"
        aria-label={`Actions for ${folder.name}`}
        onClick={e => {
          const r = e.currentTarget.getBoundingClientRect()
          onMenu(r.right - 160, r.bottom + 4)
        }}
      >⋯</button>
    </div>
  )
}

// A drag-to-reorder list of the folders directly inside one parent.
export default function FolderList({ folders, onOpen, onMenu }) {
  const { state, dispatch } = useApp()
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const handleDragEnd = ({ active, over }) => {
    if (!over || active.id === over.id) return
    const ids = folders.map(f => f.id)
    const moved = arrayMove(ids, ids.indexOf(active.id), ids.indexOf(over.id))
    dispatch({ type: 'REORDER_PROJECTS', orderedIds: moved })
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={folders.map(f => f.id)} strategy={verticalListSortingStrategy}>
        <div className="folder-list">
          {folders.map(folder => (
            <FolderRow
              key={folder.id}
              folder={folder}
              noteCount={state.notes.filter(n => n.projectId === folder.id).length}
              folderCount={state.projects.filter(p => p.parentId === folder.id).length}
              onOpen={() => onOpen(folder.id)}
              onMenu={(x, y) => onMenu(folder, x, y)}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  )
}
