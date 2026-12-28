import React, { useState, useEffect, useRef } from 'react'
import Modal from '../Popups/Modal.jsx'
import { useApp } from '../../store/AppContext.jsx'
import { folderOptions, parentIdOf } from '../../utils/projectUtils.js'

// Creates a folder (no `folder` given) or renames / moves an existing one.
// parentId is where a new folder goes by default.
export default function FolderModal({ folder = null, parentId = null, onClose }) {
  const { state, dispatch } = useApp()
  const [name, setName] = useState(folder?.name ?? '')
  const [parent, setParent] = useState(folder ? (parentIdOf(state.projects, folder) ?? '') : (parentId ?? ''))
  const inputRef = useRef(null)

  useEffect(() => { setTimeout(() => inputRef.current?.select(), 50) }, [])

  // A folder can't go inside itself or anything under it.
  const options = folderOptions(state.projects, folder?.id)
  const trimmed = name.trim()

  const save = () => {
    if (!trimmed) return
    if (folder) {
      dispatch({ type: 'UPDATE_PROJECT', id: folder.id, updates: { name: trimmed, parentId: parent || null } })
    } else {
      dispatch({ type: 'ADD_PROJECT', name: trimmed, parentId: parent || null })
    }
    onClose()
  }

  return (
    <Modal
      title={folder ? 'Edit folder' : 'New folder'}
      onClose={onClose}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={!trimmed}>
            {folder ? 'Save' : 'Create'}
          </button>
        </>
      }
    >
      <div className="form-group">
        <label className="form-label" htmlFor="folder-name">Name</label>
        <input
          id="folder-name"
          ref={inputRef}
          className="form-input"
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); save() } }}
          placeholder="e.g. Kitchen remodel"
          maxLength={80}
        />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="folder-parent">Inside</label>
        <select
          id="folder-parent"
          className="form-input"
          value={parent}
          onChange={e => setParent(e.target.value)}
        >
          <option value="">Projects (top level)</option>
          {options.map(o => (
            <option key={o.id} value={o.id}>{'   '.repeat(o.depth + 1)}{o.name}</option>
          ))}
        </select>
      </div>
    </Modal>
  )
}
