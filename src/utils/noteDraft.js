// Text typed in the new-note box but not saved yet. It is kept on this device,
// one draft per place (the Notes tab or a folder), so that leaving the page or
// closing the app does not lose it.
const EMPTY = { body: '', date: '' };

export const draftKey = (uid, projectId) => `planner-note-draft:${uid || ''}:${projectId || 'notes'}`;

export function loadDraft(key) {
  try { return { ...EMPTY, ...JSON.parse(localStorage.getItem(key)) }; } catch { return EMPTY; }
}

export function saveDraft(key, { body, date }) {
  try {
    if (body.trim()) localStorage.setItem(key, JSON.stringify({ body, date }));
    else localStorage.removeItem(key);
  } catch { /* storage blocked or full */ }
}
