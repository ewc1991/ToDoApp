import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { draftKey, loadDraft, saveDraft } from './noteDraft.js'
import { appendTranscript } from './useSpeechInput.js'

describe('note drafts', () => {
  let store
  beforeEach(() => {
    store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps one draft per user and place, and forgets it once empty', () => {
    const notes = draftKey('u', null)
    saveDraft(notes, { body: 'half a thought', date: '2026-03-10' })
    expect(loadDraft(notes)).toEqual({ body: 'half a thought', date: '2026-03-10' })
    expect(loadDraft(draftKey('u', 'folder')).body).toBe('')
    expect(loadDraft(draftKey('other', null)).body).toBe('')
    saveDraft(notes, { body: '', date: '' })
    expect(store.size).toBe(0)
  })

  it('works without storage', () => {
    vi.stubGlobal('localStorage', undefined)
    saveDraft('k', { body: 'x', date: '' })
    expect(loadDraft('k')).toEqual({ body: '', date: '' })
  })
})

describe('appendTranscript', () => {
  it('puts exactly one space between phrases', () => {
    expect(appendTranscript('Milk', ' and bread')).toBe('Milk and bread')
    expect(appendTranscript('Milk\n', 'bread')).toBe('Milk\nbread')
    expect(appendTranscript('', ' milk ')).toBe('milk')
    expect(appendTranscript('Milk', ' ')).toBe('Milk')
  })
})
