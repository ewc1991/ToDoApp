// The exact shape of each saved record. Shared by the app (AppContext) and the
// MCP server (api/_planner.js), so something added through Claude is
// indistinguishable from something typed into the app.
import { toTitleCase, titleCaseNote } from './titleCase.js';
import { instanceId } from './recurringUtils.js';

export const genId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
export const ts = () => new Date().toISOString();

// Next sortIndex that can't collide with an existing one.
// (tasks.length collides as soon as anything has been deleted.)
export const nextSortIndex = (tasks) =>
  tasks.reduce((max, t) => Math.max(max, t.sortIndex ?? -1), -1) + 1;

export const newTask = (fields, tasks) => ({
  id: genId(), title: toTitleCase(fields.title), notes: fields.notes || '',
  completed: false, assignedDate: fields.assignedDate || null,
  recurringTemplateId: fields.recurringTemplateId || null,
  priority: fields.priority || null,
  sortIndex: nextSortIndex(tasks),
  createdAt: ts(), updatedAt: ts(),
});

// One occurrence of a recurring template.
export const newInstance = (template, dateStr, sortIndex) => ({
  id: instanceId(template.id, dateStr), title: template.title, notes: template.notes || '',
  completed: false, assignedDate: dateStr, recurringTemplateId: template.id,
  priority: null, sortIndex,
  createdAt: ts(), updatedAt: ts(),
});

// An all-day block gets explicit nulls for its times: Firestore rejects
// undefined, and a stray clock value would put it back on the grid.
export const newBlock = (fields) => {
  const allDay = Boolean(fields.allDay);
  return {
    id: genId(), title: toTitleCase(fields.title), notes: fields.notes || '',
    completed: false, date: fields.date, allDay,
    startTime: allDay ? null : fields.startTime,
    endTime: allDay ? null : fields.endTime,
    todoTaskId: fields.todoTaskId || null,
    createdAt: ts(), updatedAt: ts(),
  };
};

// The fields that differ from what a form opened with. Saving only these keeps
// a change made elsewhere while the form was open.
export const changedFields = (initial, current) =>
  Object.fromEntries(Object.entries(current).filter(([k, v]) => v !== initial[k]));

export const newNote = (fields) => ({
  id: genId(), body: titleCaseNote(fields.body || ''),
  projectId: fields.projectId || null,
  createdAt: ts(), updatedAt: ts(),
});

// Edits get the same Title Case as new items, but only when the edit touches
// that field — completing or moving an item leaves its text alone.
export const withTitleCase = (updates, field, fn) => ({
  ...updates,
  ...(typeof updates[field] === 'string' ? { [field]: fn(updates[field]) } : {}),
  updatedAt: ts(),
});
