// What the MCP tools actually do, kept apart from the protocol so it can be
// tested against a fake database. Every function takes `user`, the Firestore
// document that owns the planner's collections.
//
// These follow the same rules as the dispatch wrapper in AppContext; record
// shapes come from the shared builders in src/utils/records.js.
import { newTask, newBlock, newNote, withTitleCase, ts } from '../src/utils/records.js';
import { toTitleCase, titleCaseNote } from '../src/utils/titleCase.js';
import { addDays, getDayOfWeek, DAY_NAMES_LONG } from '../src/utils/dateUtils.js';
import { timeToMinutes, endAfter, isAllDay, blockEndMinutes } from '../src/utils/timeUtils.js';
import { asOfToday, tasksToRoll, blocksToCarry, carryFrom, movesWithBlock } from '../src/utils/taskUtils.js';
import { templatesNeedingInstance } from '../src/utils/recurringUtils.js';
import { dateInZone } from './_time.js';

// A mistake the caller can fix. Its message is shown to Claude; anything else
// that throws is logged and reported only as a generic failure.
export class PlannerError extends Error {}

const docsOf = (snap) => snap.docs.map(d => d.data());
const all = (user, name) => user.collection(name).get().then(docsOf);

async function mustGet(user, name, id, label) {
  const snap = await user.collection(name).doc(id).get();
  if (!snap.exists) throw new PlannerError(`No ${label} with id "${id}". List them again to get current ids.`);
  return snap.data();
}

// Until the app is opened each day, unfinished blocks from earlier are still
// stored under their old date but shown as today's. The write tools have to agree
// with what was shown. Returns the date a block counts as being on.
async function effectiveDates(user, now) {
  const today = dateInZone(now);
  const settings = await user.collection('settings').doc('data').get();
  const from = carryFrom(settings.exists ? settings.data().lastBlockCarryDate : null, today);
  return (block) => (blocksToCarry([block], today, from).length ? today : block.date);
}

// The same for a task: an overdue one counts as today's.
async function rollsToToday(user, task, today) {
  return tasksToRoll([task], await all(user, 'recurringTemplates'), today).length > 0;
}

const taskView = (t) => ({
  id: t.id, title: t.title,
  ...(t.notes ? { notes: t.notes } : {}),
  date: t.assignedDate || null,
  completed: Boolean(t.completed),
  high_priority: t.priority === 'high',
  ...(t.recurringTemplateId ? { recurring: true } : {}),
});

const blockView = (b) => ({
  id: b.id, title: b.title,
  ...(b.notes ? { notes: b.notes } : {}),
  date: b.date,
  ...(isAllDay(b) ? { all_day: true } : { start: b.startTime, end: b.endTime }),
  completed: Boolean(b.completed),
  ...(b.todoTaskId ? { task_id: b.todoTaskId } : {}),
});

const bySort = (a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0);
const byClock = (a, b) =>
  (isAllDay(b) ? 1 : 0) - (isAllDay(a) ? 1 : 0)
  || timeToMinutes(a.startTime) - timeToMinutes(b.startTime);

export async function getSchedule(user, { start_date, days = 1 } = {}, now = new Date()) {
  const today = dateInZone(now);
  const start = start_date || today;
  const [tasks, storedBlocks, templates, settings] = await Promise.all([
    all(user, 'tasks'), all(user, 'scheduledBlocks'), all(user, 'recurringTemplates'),
    user.collection('settings').doc('data').get(),
  ]);

  // The app moves unfinished items to today when it is first opened each day.
  // Until then they still carry an old date, so show them where the app is
  // about to put them. Nothing is written here: the app stays the only thing
  // that moves items or creates recurring ones, or both could do it at once.
  const saved = settings.exists ? settings.data() : {};
  const { tasks: dated, blocks } = asOfToday({
    tasks, blocks: storedBlocks, templates, todayStr: today, lastBlockCarryDate: saved.lastBlockCarryDate,
  });
  // A day already opened has all it will get; anything missing was deleted.
  const generated = new Set(saved.generatedDates || []);

  const result = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(start, i);
    const onDay = blocks.filter(b => b.date === date).sort(byClock);
    // A task given a time is represented by its block, not listed twice.
    const promoted = new Set(onDay.filter(b => b.todoTaskId).map(b => b.todoTaskId));
    const pending = date >= today && !generated.has(date) ? templatesNeedingInstance(templates, dated, date) : [];
    result.push({
      date,
      weekday: DAY_NAMES_LONG[getDayOfWeek(date)],
      blocks: onDay.map(blockView),
      tasks: dated.filter(t => t.assignedDate === date && !promoted.has(t.id)).sort(bySort).map(taskView),
      ...(pending.length ? { recurring_not_created_yet: pending.map(t => t.title) } : {}),
    });
  }
  return { today, days: result };
}

export async function listTasks(user, { status = 'open', when = 'any', query, limit = 50 } = {}, now = new Date()) {
  const today = dateInZone(now);
  const q = query?.trim().toLowerCase();
  const [tasks, templates] = await Promise.all([all(user, 'tasks'), all(user, 'recurringTemplates')]);
  // A daily item missed on an earlier day is over: the app never moves it to
  // today or lists it as to do. Listed here, two weeks of them bury real tasks.
  const rolls = new Set(tasksToRoll(tasks, templates, today).map(t => t.id));
  const missed = (t) => t.recurringTemplateId && !t.completed && t.assignedDate < today && !rolls.has(t.id);
  const matches = tasks
    .filter(t => !missed(t))
    .filter(t => status === 'all' || Boolean(t.completed) === (status === 'completed'))
    .filter(t => {
      if (when === 'no_date') return !t.assignedDate;
      if (when === 'today') return t.assignedDate === today;
      if (when === 'overdue') return t.assignedDate && t.assignedDate < today;
      if (when === 'upcoming') return t.assignedDate && t.assignedDate > today;
      return true;
    })
    .filter(t => !q || `${t.title}\n${t.notes || ''}`.toLowerCase().includes(q))
    .sort(bySort);
  return { today, total: matches.length, tasks: matches.slice(0, limit).map(taskView) };
}

export async function addTask(user, { title, notes, date, high_priority }) {
  const task = newTask({
    title: title.trim(), notes, assignedDate: date, priority: high_priority ? 'high' : null,
  }, await all(user, 'tasks'));
  await user.collection('tasks').doc(task.id).set(task);
  return taskView(task);
}

export async function updateTask(user, { task_id, title, notes, date, high_priority }) {
  const changes = {
    ...(title !== undefined ? { title: title.trim() } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(date !== undefined ? { assignedDate: date } : {}),
    ...(high_priority !== undefined ? { priority: high_priority ? 'high' : null } : {}),
  };
  if (!Object.keys(changes).length) throw new PlannerError('Nothing to change was given.');
  const task = await mustGet(user, 'tasks', task_id, 'task');
  // A recurring item with no date appears on no page; make it an ordinary to-do.
  if (task.recurringTemplateId && date === null) changes.recurringTemplateId = null;
  const updates = withTitleCase(changes, 'title', toTitleCase);
  await user.collection('tasks').doc(task_id).update(updates);
  return taskView({ ...task, ...updates });
}

// Sets the state rather than flipping it, so a retried call cannot undo itself.
export async function setTaskCompleted(user, { task_id, completed }, now = new Date()) {
  const task = await mustGet(user, 'tasks', task_id, 'task');
  const linked = await user.collection('scheduledBlocks').where('todoTaskId', '==', task_id).get();
  const updates = { completed, updatedAt: ts() };
  const batch = user.firestore.batch();
  // Something overdue is finished today, which is where it was shown.
  const today = dateInZone(now);
  const rolls = completed && await rollsToToday(user, task, today);
  const taskUpdates = { ...updates, ...(rolls ? { assignedDate: today } : {}) };
  const dateOf = await effectiveDates(user, now);
  batch.update(user.collection('tasks').doc(task_id), taskUpdates);
  linked.docs.forEach(d => batch.update(d.ref, { ...updates, date: dateOf(d.data()) }));
  batch.set(user.collection('settings').doc('data'),
    { lastCompletedTask: completed ? { ...task, completed } : null }, { merge: true });
  await batch.commit();
  return taskView({ ...task, ...taskUpdates });
}

function checkTimes(start, end) {
  if (timeToMinutes(end) <= timeToMinutes(start)) {
    throw new PlannerError(`End time ${end} must be after start time ${start}, on the same day.`);
  }
}

export async function addBlock(user, { title, task_id, date, start, end, all_day = false, notes }, now = new Date()) {
  if (!all_day && !start) throw new PlannerError('Give a start time, or set all_day to true.');
  if (all_day && (start || end)) throw new PlannerError('An all-day item cannot have a start or end time.');
  if (!title?.trim() && !task_id) throw new PlannerError('Give a title, or the task_id of a task to schedule.');
  const endTime = all_day ? null : (end || endAfter(start));
  if (!all_day) checkTimes(start, endTime);

  const task = task_id ? await mustGet(user, 'tasks', task_id, 'task') : null;
  if (task?.completed) throw new PlannerError('That task is already completed.');
  if (task) {
    // Two blocks for one task on one day would show it twice.
    const linked = await user.collection('scheduledBlocks').where('todoTaskId', '==', task_id).get();
    const dateOf = await effectiveDates(user, now);
    const same = docsOf(linked).find(b => dateOf(b) === date);
    if (same) throw new PlannerError(`That task is already on ${date} as block "${same.id}". Use update_block to move it.`);
  }

  const block = newBlock({
    title: title?.trim() || task.title,
    notes: notes ?? task?.notes,
    date, allDay: all_day, startTime: start, endTime, todoTaskId: task_id,
  });
  await user.collection('scheduledBlocks').doc(block.id).set(block);
  return blockView(block);
}

export async function updateBlock(user, { block_id, title, notes, date, start, end, all_day }, now = new Date()) {
  if ([title, notes, date, start, end, all_day].every(v => v === undefined)) {
    throw new PlannerError('Nothing to change was given.');
  }
  const block = await mustGet(user, 'scheduledBlocks', block_id, 'block');
  if (all_day && (start || end)) throw new PlannerError('An all-day item cannot have a start or end time.');

  const changes = {
    ...(title !== undefined ? { title: title.trim() } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
  const shownDate = (await effectiveDates(user, now))(block);
  const newDate = date ?? shownDate;
  if (newDate !== block.date) changes.date = newDate;
  if (all_day) {
    Object.assign(changes, { allDay: true, startTime: null, endTime: null });
  } else if (start || end || (all_day === false && isAllDay(block))) {
    const startTime = start || block.startTime;
    if (!startTime) throw new PlannerError('Give a start time to put an all-day item on the clock.');
    // Moving the start alone keeps the length, as dragging it in the app does.
    const length = isAllDay(block) ? 30 : blockEndMinutes(block) - timeToMinutes(block.startTime);
    const endTime = end || endAfter(startTime, length);
    checkTimes(startTime, endTime);
    Object.assign(changes, { allDay: false, startTime, endTime });
  }
  const updates = withTitleCase(changes, 'title', toTitleCase);
  const batch = user.firestore.batch();
  batch.update(user.collection('scheduledBlocks').doc(block_id), updates);
  // A task due the day its block was on moves with it, as in the app.
  if (updates.date && block.todoTaskId) {
    const ref = user.collection('tasks').doc(block.todoTaskId);
    const snap = await ref.get();
    const task = snap.exists ? snap.data() : null;
    const today = dateInZone(now);
    const shown = task && { ...task, ...(await rollsToToday(user, task, today) ? { assignedDate: today } : {}) };
    if (task && (movesWithBlock(shown, shownDate, updates.date, await all(user, 'tasks'))
      || (!task.recurringTemplateId && task.assignedDate === block.date))) {
      batch.update(ref, { assignedDate: updates.date, updatedAt: ts() });
    }
  }
  await batch.commit();
  return blockView({ ...block, ...updates });
}

export async function setBlockCompleted(user, { block_id, completed }, now = new Date()) {
  const block = await mustGet(user, 'scheduledBlocks', block_id, 'block');
  const updates = { completed, updatedAt: ts() };
  const batch = user.firestore.batch();
  const date = (await effectiveDates(user, now))(block);
  batch.update(user.collection('scheduledBlocks').doc(block_id), { ...updates, date });
  if (block.todoTaskId) {
    const ref = user.collection('tasks').doc(block.todoTaskId);
    const task = await ref.get();
    // The task may have been deleted since; updating it would fail the batch.
    if (task.exists) {
      // Something overdue is finished today, together with its block.
      const today = dateInZone(now);
      const rolls = completed && await rollsToToday(user, task.data(), today);
      batch.update(ref, { ...updates, ...(rolls ? { assignedDate: today } : {}) });
      if (completed) {
        batch.set(user.collection('settings').doc('data'),
          { lastCompletedTask: { ...task.data(), completed } }, { merge: true });
      }
    }
  }
  await batch.commit();
  return blockView({ ...block, ...updates, date });
}

export async function addNote(user, { body }) {
  // Unread, like webhook notes, so the Notes tab badge shows something arrived.
  const note = { ...newNote({ body: body.trim() }), unread: true };
  await user.collection('notes').doc(note.id).set(note);
  return { id: note.id, body: note.body };
}

// Deletes hand back everything that was removed: the app has no undo, so this
// is what lets Claude put something back if it was the wrong one.
export async function deleteTask(user, { task_id }) {
  const task = await mustGet(user, 'tasks', task_id, 'task');
  const linked = await user.collection('scheduledBlocks').where('todoTaskId', '==', task_id).get();
  const batch = user.firestore.batch();
  batch.delete(user.collection('tasks').doc(task_id));
  linked.docs.forEach(d => batch.delete(d.ref));
  await batch.commit();
  return { deleted_task: taskView(task), deleted_blocks: docsOf(linked).map(blockView) };
}

// Leaves the task it came from in place, as deleting a block in the app does.
export async function deleteBlock(user, { block_id }) {
  const block = await mustGet(user, 'scheduledBlocks', block_id, 'block');
  await user.collection('scheduledBlocks').doc(block_id).delete();
  return { deleted_block: blockView(block) };
}

export async function deleteNote(user, { note_id }) {
  const note = await mustGet(user, 'notes', note_id, 'note');
  await user.collection('notes').doc(note_id).delete();
  return { deleted_note: { id: note.id, body: note.body } };
}

// The whole note. Search shortens long ones, and rewriting a note from a
// shortened copy would silently drop the rest of it.
export async function getNote(user, { note_id }) {
  const note = await mustGet(user, 'notes', note_id, 'note');
  return { id: note.id, body: note.body || '', created: note.createdAt };
}

export async function updateNote(user, { note_id, body, append }) {
  if ((body === undefined) === (append === undefined)) {
    throw new PlannerError('Give either body, to replace the whole note, or append, to add to the end.');
  }
  // In a transaction: two additions at once would otherwise each start from the
  // same text, and the second would erase the first.
  return user.firestore.runTransaction(async (tx) => {
    const ref = user.collection('notes').doc(note_id);
    const snap = await tx.get(ref);
    if (!snap.exists) throw new PlannerError(`No note with id "${note_id}". List them again to get current ids.`);
    const note = snap.data();
    const before = note.body || '';
    const next = body !== undefined ? body.trim() : [before.trimEnd(), append.trim()].filter(Boolean).join('\n');
    const updates = withTitleCase({ body: next }, 'body', titleCaseNote);
    tx.update(ref, updates);
    // The old text comes back on a rewrite, since the app keeps no history.
    return { id: note.id, body: updates.body, ...(body !== undefined ? { previous_body: before } : {}) };
  });
}

const NOTE_PREVIEW = 2000;

export async function searchNotes(user, { query, limit = 20 } = {}) {
  const [notes, projects] = await Promise.all([all(user, 'notes'), all(user, 'projects')]);
  const folder = new Map(projects.map(p => [p.id, p.name]));
  const q = query?.trim().toLowerCase();
  const matches = notes
    .filter(n => !q || (n.body || '').toLowerCase().includes(q))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return {
    total: matches.length,
    notes: matches.slice(0, limit).map(n => ({
      id: n.id,
      body: (n.body || '').slice(0, NOTE_PREVIEW),
      ...((n.body || '').length > NOTE_PREVIEW ? { truncated: true } : {}),
      ...(folder.has(n.projectId) ? { folder: folder.get(n.projectId) } : {}),
      created: n.createdAt,
    })),
  };
}
