import React, { createContext, useContext, useReducer, useEffect, useCallback, useRef, useState } from 'react';
import {
  doc, collection,
  setDoc, updateDoc, deleteDoc, writeBatch, runTransaction, arrayUnion, getDoc, getDocs,
  getDocsFromServer, query, where, limit,
  onSnapshot,
} from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from './AuthContext';
import { today, formatDate } from '../utils/dateUtils';
import { templatesNeedingInstance, templateEditPlan, shouldRecurOnDate, ROLLOVER_TYPES } from '../utils/recurringUtils';
import { reorderPlan, asOfToday, movesWithBlock } from '../utils/taskUtils';
import { descendantIds, nextFolderIndex } from '../utils/projectUtils';
import { toTitleCase, titleCaseNote, TITLE_CASE_VERSION } from '../utils/titleCase';
import {
  genId, ts, nextSortIndex, newTask, newBlock, newNote, newInstance, withTitleCase,
} from '../utils/records';

// Non-rolling recurring instances are deleted once older than this, so they
// don't accumulate in Firestore (and in memory) forever.
const STALE_RECURRING_DAYS = 14;

const dateDaysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return formatDate(d);
};

// One-time pass that brings everything saved before Title Case existed into
// line. Stamped in settings so it runs once per account, from whichever device
// opens first; running twice would be harmless anyway, since Title Case of
// Title Case is unchanged. updatedAt is left alone: this is not an edit.
const SAVED_TITLE_FIELDS = [
  ['tasks', 'title', toTitleCase],
  ['scheduledBlocks', 'title', toTitleCase],
  ['recurringTemplates', 'title', toTitleCase],
  ['projects', 'name', toTitleCase],
  ['notes', 'body', titleCaseNote],
];
const BATCH_LIMIT = 450; // Firestore allows 500 writes per batch

async function convertSavedTitles(uid) {
  const writes = [];
  for (const [coll, field, fn] of SAVED_TITLE_FIELDS) {
    const snap = await getDocs(collection(db, 'users', uid, coll));
    snap.docs.forEach(d => {
      const value = d.data()[field];
      if (typeof value !== 'string') return;
      const next = fn(value);
      if (next !== value) writes.push([doc(db, 'users', uid, coll, d.id), { [field]: next }]);
    });
  }
  for (let i = 0; i < writes.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    writes.slice(i, i + BATCH_LIMIT).forEach(([ref, data]) => batch.update(ref, data));
    await batch.commit();
  }
  // Stamped last, so a pass cut short by a closed tab simply runs again.
  await setDoc(doc(db, 'users', uid, 'settings', 'data'),
    { titleCaseVersion: TITLE_CASE_VERSION }, { merge: true });
}

// Reads from the server through a query no listener uses. Asking with the same
// query as a listener is answered from that listener's last view, which on a
// phone that has just woken can be hours old.
const readServer = async (uid, name, ...filters) => {
  const snap = await getDocsFromServer(query(collection(db, 'users', uid, name), ...filters, limit(10000)));
  return snap.docs;
};
const readAll = async (uid, name, ...filters) =>
  (await readServer(uid, name, ...filters)).map(d => d.data());

// Creates a day's recurring items. In a transaction, which checks what is on the
// server at that moment and fails when offline. A plain write would wait on this
// device and later land on top of items finished or edited elsewhere.
async function createInstances(uid, dateStr, sortBase) {
  const [templates, onDay] = await Promise.all([
    readAll(uid, 'recurringTemplates'),
    readAll(uid, 'tasks', where('assignedDate', '==', dateStr)),
  ]);
  const wanted = templatesNeedingInstance(templates, onDay, dateStr)
    .map((t, i) => newInstance(t, dateStr, sortBase + i));
  const settingsRef = doc(db, 'users', uid, 'settings', 'data');
  await runTransaction(db, async tx => {
    const settings = (await tx.get(settingsRef)).data() || {};
    if ((settings.generatedDates || []).includes(dateStr)) return;
    const refs = wanted.map(t => doc(db, 'users', uid, 'tasks', t.id));
    const found = await Promise.all(refs.map(r => tx.get(r)));
    wanted.forEach((t, i) => { if (!found[i].exists()) tx.set(refs[i], t); });
    tx.set(settingsRef, { generatedDates: arrayUnion(dateStr) }, { merge: true });
  });
}

// One-time migration from the old single-document format.
async function migrateLegacy(uid) {
  const oldRef = doc(db, 'users', uid, 'data', 'plannerState');
  const oldSnap = await getDoc(oldRef);
  if (!oldSnap.exists()) return;
  const old = oldSnap.data();
  const batch = writeBatch(db);
  (old.tasks || []).forEach((t, i) =>
    batch.set(doc(db, 'users', uid, 'tasks', t.id), { ...t, sortIndex: i }));
  (old.scheduledBlocks || []).forEach(b =>
    batch.set(doc(db, 'users', uid, 'scheduledBlocks', b.id), b));
  (old.recurringTemplates || []).forEach(t =>
    batch.set(doc(db, 'users', uid, 'recurringTemplates', t.id), t));
  batch.set(doc(db, 'users', uid, 'settings', 'data'), {
    generatedDates: old.generatedDates || [],
    calendarMonth: old.calendarMonth ?? new Date().getMonth(),
    calendarYear: old.calendarYear ?? new Date().getFullYear(),
    lastVisitDate: old.lastVisitDate ?? today(),
    showCompletedTasks: old.showCompletedTasks ?? false,
    lastCompletedTask: old.lastCompletedTask ?? null,
  });
  batch.delete(oldRef);
  await batch.commit();
}

// Built fresh each time rather than frozen at module load: a PWA left open
// across midnight, or across a month boundary, would otherwise reset to the
// month it was first loaded in.
const makeInitialState = () => {
  const now = new Date();
  return {
  tasks: [],
  scheduledBlocks: [],
  recurringTemplates: [],
  notes: [],
  // Folders for notes (the Projects tab). Each: { id, name, parentId, sortIndex }.
  projects: [],
  // The folder open on the Projects tab; null is the top level. Client-only.
  currentProjectId: null,
  // The day whose rollover has been saved, working from the server's copy.
  // Recurring items are only created once this is today: before that, what is
  // on screen may be a stale offline copy.
  dayReady: null,
  generatedDates: [],
  currentPage: 'calendar',
  currentPlannerDate: null,
  calendarMonth: now.getMonth(),
  calendarYear: now.getFullYear(),
  lastVisitDate: today(),
  lastCompletedTask: null,
  showCompletedTasks: false,
  // 'day' or 'week'. Week is desktop-only; a phone always gets the day view.
  plannerView: 'day',
  };
};

// What the screen goes back to when a new day starts.
const newDayView = () => {
  const now = new Date();
  return {
    currentPlannerDate: null, lastVisitDate: today(), lastCompletedTask: null,
    calendarMonth: now.getMonth(), calendarYear: now.getFullYear(),
  };
};

// Merge settings from Firestore into current state, preserving client-only navigation state.
// `hydrate` is true only for the first snapshot after sign-in.
function applySettings(state, settings, hydrate) {
  const todayStr = today();
  const { currentPlannerDate: incomingDate, lastVisitDate: incomingVisit, ...rest } = settings;
  const merged = { ...state, ...rest };
  // Which day you're viewing — and the visit date that decides whether to reset it — is
  // restored once on load, then owned entirely by the client. Any later echo would be
  // stale: writes like GENERATE_RECURRING_FOR_DATE merge into the same settings doc
  // before the debounced save has stored the new visit date, so their snapshots still
  // carry yesterday's. Honouring that reset the open day the moment it was tapped, and
  // the first tap on a date each day just dropped back to the calendar.
  // The same goes for the month, the view and the completed toggle: they are saved
  // a second late, so an echo in between would flip them back.
  if (!hydrate) {
    const { calendarMonth, calendarYear, plannerView, showCompletedTasks } = state;
    return { ...merged, calendarMonth, calendarYear, plannerView, showCompletedTasks };
  }
  if ((incomingVisit ?? state.lastVisitDate) !== todayStr) {
    return { ...merged, ...newDayView() };
  }
  if (incomingDate !== undefined) merged.currentPlannerDate = incomingDate;
  return merged;
}

function reducer(state, action) {
  switch (action.type) {

    // ── Firestore load actions ─────────────────────────────
    case 'RESET':
      return makeInitialState();

    case 'SET_TASKS': {
      const sorted = [...action.tasks].sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0));
      return { ...state, tasks: sorted };
    }

    case 'SET_SCHEDULED_BLOCKS':
      return { ...state, scheduledBlocks: action.scheduledBlocks };

    case 'SET_RECURRING_TEMPLATES':
      return { ...state, recurringTemplates: action.recurringTemplates };

    case 'SET_NOTES':
      return { ...state, notes: action.notes };

    case 'ADD_NOTE':
      return { ...state, notes: [action.note, ...state.notes] };

    case 'UPDATE_NOTE':
      return {
        ...state,
        notes: state.notes.map(n => n.id === action.id ? { ...n, ...action.updates, updatedAt: ts() } : n),
      };

    case 'MARK_NOTES_READ':
      return { ...state, notes: state.notes.map(n => n.unread ? { ...n, unread: false } : n) };

    case 'DELETE_NOTE':
      return { ...state, notes: state.notes.filter(n => n.id !== action.id) };

    // ── Projects (note folders) ─────────────────────────────
    case 'SET_PROJECTS':
      return { ...state, projects: action.projects };

    case 'ADD_PROJECT':
      return { ...state, projects: [...state.projects, action.project] };

    case 'UPDATE_PROJECT':
      return {
        ...state,
        projects: state.projects.map(p => p.id === action.id ? { ...p, ...action.updates } : p),
      };

    case 'DELETE_PROJECT': {
      const gone = new Set(action.removedIds);
      const deleted = state.projects.find(p => p.id === action.id);
      return {
        ...state,
        projects: state.projects.filter(p => !gone.has(p.id)),
        // Notes inside go back to the Notes tab rather than being lost.
        notes: state.notes.map(n => gone.has(n.projectId) ? { ...n, projectId: null } : n),
        currentProjectId: gone.has(state.currentProjectId)
          ? (deleted?.parentId ?? null)
          : state.currentProjectId,
      };
    }

    case 'REORDER_PROJECTS': {
      const order = new Map(action.orderedIds.map((id, i) => [id, i]));
      return {
        ...state,
        projects: state.projects.map(p => order.has(p.id) ? { ...p, sortIndex: order.get(p.id) } : p),
      };
    }

    case 'OPEN_PROJECT':
      return { ...state, currentProjectId: action.id ?? null, currentPage: 'projects' };

    case 'SET_SETTINGS':
      return applySettings(state, action.settings, action.hydrate);

    // ── Tasks ───────────────────────────────────────────────
    case 'ADD_TASK':
      return { ...state, tasks: [...state.tasks, action.task] };

    case 'UPDATE_TASK':
      return {
        ...state,
        tasks: state.tasks.map(t => t.id === action.id ? { ...t, ...action.updates, updatedAt: ts() } : t),
      };

    case 'DELETE_TASK':
      return {
        ...state,
        tasks: state.tasks.filter(t => t.id !== action.id),
        scheduledBlocks: state.scheduledBlocks.filter(b => b.todoTaskId !== action.id),
      };

    case 'TOGGLE_TASK_COMPLETE': {
      const task = state.tasks.find(t => t.id === action.id);
      if (!task) return state;
      const completed = !task.completed;
      return {
        ...state,
        tasks: state.tasks.map(t => t.id === action.id ? { ...t, completed, updatedAt: ts() } : t),
        scheduledBlocks: state.scheduledBlocks.map(b =>
          b.todoTaskId === action.id ? { ...b, completed, updatedAt: ts() } : b
        ),
        lastCompletedTask: completed ? { ...task, completed } : state.lastCompletedTask,
      };
    }

    case 'UNDO_LAST_COMPLETION': {
      const { lastCompletedTask } = state;
      if (!lastCompletedTask) return state;
      return {
        ...state,
        tasks: state.tasks.map(t => t.id === lastCompletedTask.id ? { ...t, completed: false, updatedAt: ts() } : t),
        scheduledBlocks: state.scheduledBlocks.map(b =>
          b.todoTaskId === lastCompletedTask.id ? { ...b, completed: false, updatedAt: ts() } : b
        ),
        lastCompletedTask: null,
      };
    }

    case 'REORDER_TASKS': {
      const taskMap = Object.fromEntries(state.tasks.map(t => [t.id, t]));
      const newTasks = [...state.tasks];
      reorderPlan(state.tasks, action.orderedIds).forEach(({ id, sortIndex }) => {
        newTasks[sortIndex] = { ...taskMap[id], sortIndex };
      });
      return { ...state, tasks: newTasks };
    }

    // ── Scheduled blocks ────────────────────────────────────
    case 'ADD_SCHEDULED_BLOCK':
      return { ...state, scheduledBlocks: [...state.scheduledBlocks, action.block] };

    case 'UPDATE_SCHEDULED_BLOCK':
      return {
        ...state,
        scheduledBlocks: state.scheduledBlocks.map(b =>
          b.id === action.id ? { ...b, ...action.updates, updatedAt: ts() } : b
        ),
        tasks: action.taskMove
          ? state.tasks.map(t => t.id === action.taskMove.id ? { ...t, assignedDate: action.taskMove.date, updatedAt: ts() } : t)
          : state.tasks,
      };

    case 'DELETE_SCHEDULED_BLOCK':
      return { ...state, scheduledBlocks: state.scheduledBlocks.filter(b => b.id !== action.id) };

    case 'TOGGLE_BLOCK_COMPLETE': {
      const block = state.scheduledBlocks.find(b => b.id === action.id);
      if (!block) return state;
      const completed = !block.completed;
      return {
        ...state,
        scheduledBlocks: state.scheduledBlocks.map(b => b.id === action.id ? { ...b, completed, updatedAt: ts() } : b),
        tasks: block.todoTaskId
          ? state.tasks.map(t => t.id === block.todoTaskId ? { ...t, completed, updatedAt: ts() } : t)
          : state.tasks,
        lastCompletedTask: completed && block.todoTaskId
          ? state.tasks.find(t => t.id === block.todoTaskId) || state.lastCompletedTask
          : state.lastCompletedTask,
      };
    }

    // ── Recurring templates ─────────────────────────────────
    case 'ADD_RECURRING_TEMPLATE':
      return {
        ...state,
        recurringTemplates: [...state.recurringTemplates, action.template],
        tasks: [...state.tasks, ...action.newTasks],
      };

    case 'UPDATE_RECURRING_TEMPLATE': {
      const removed = new Set(action.plan?.removeIds);
      const renamed = new Set(action.plan?.renameIds);
      return {
        ...state,
        recurringTemplates: state.recurringTemplates.map(t =>
          t.id === action.id ? { ...t, ...action.updates, updatedAt: ts() } : t
        ),
        tasks: [
          ...state.tasks
            .filter(t => !removed.has(t.id))
            .map(t => renamed.has(t.id) ? { ...t, ...action.text, updatedAt: ts() } : t),
          ...(action.newTasks ?? []),
        ],
      };
    }

    case 'DELETE_RECURRING_TEMPLATE':
      return {
        ...state,
        recurringTemplates: state.recurringTemplates.filter(t => t.id !== action.id),
        tasks: state.tasks.filter(t => t.recurringTemplateId !== action.id),
      };

    // ── Navigation ──────────────────────────────────────────
    case 'NAVIGATE_PAGE':
      return {
        ...state,
        currentPage: action.page,
        currentPlannerDate: (action.page === 'calendar' && state.currentPage === 'calendar')
          ? null
          : state.currentPlannerDate,
      };

    case 'NAVIGATE_DATE':
      return { ...state, currentPlannerDate: action.dateStr, currentPage: 'calendar', lastVisitDate: today() };

    case 'NAVIGATE_CALENDAR':
      return { ...state, currentPlannerDate: null };

    case 'NAVIGATE_MONTH': {
      let { calendarMonth: m, calendarYear: y } = state;
      if (action.dir === 'prev') { m--; if (m < 0) { m = 11; y--; } }
      else { m++; if (m > 11) { m = 0; y++; } }
      return { ...state, calendarMonth: m, calendarYear: y };
    }

    case 'SET_MONTH_YEAR':
      return { ...state, calendarMonth: action.month, calendarYear: action.year };

    case 'TOGGLE_SHOW_COMPLETED_TASKS':
      return { ...state, showCompletedTasks: !state.showCompletedTasks };

    case 'SET_PLANNER_VIEW':
      return { ...state, plannerView: action.view };

    // The app stayed open (or was resumed from the background) into a new day:
    // start it the way a fresh load would.
    case 'NEW_DAY':
      return { ...state, ...newDayView() };

    case 'DAY_READY':
      return { ...state, dayReady: action.date };

    default:
      return state;
  }
}

const AppContext = createContext(null);

export function AppProvider({ children }) {
  const [state, baseDispatch] = useReducer(reducer, undefined, makeInitialState);
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const stateRef = useRef(state);
  const settingsReadyRef = useRef(false);
  // Dates being generated right now, so a second dispatch does not repeat the work.
  const generatingRef = useRef(new Set());
  const [networkError, setNetworkError] = useState(null);
  const networkErrorTimerRef = useRef(null);
  const handleErrRef = useRef((e) => {
    console.error(e);
    setNetworkError('Failed to save. Check your connection.');
    clearTimeout(networkErrorTimerRef.current);
    networkErrorTimerRef.current = setTimeout(() => setNetworkError(null), 5000);
  });

  useEffect(() => { stateRef.current = state; }, [state]);

  // Dispatch wrapper — updates local state AND writes the targeted Firestore doc(s)
  const dispatch = useCallback((action) => {
    const s = stateRef.current;
    let enriched = action;

    switch (action.type) {

      case 'ADD_TASK': {
        const task = newTask(action, s.tasks);
        enriched = { ...action, task };
        if (uid) setDoc(doc(db, 'users', uid, 'tasks', task.id), task).catch(handleErrRef.current);
        break;
      }

      case 'UPDATE_TASK': {
        const updates = withTitleCase(action.updates, 'title', toTitleCase);
        enriched = { ...action, updates };
        if (uid) updateDoc(doc(db, 'users', uid, 'tasks', action.id), updates).catch(handleErrRef.current);
        break;
      }

      case 'DELETE_TASK': {
        if (uid) {
          deleteDoc(doc(db, 'users', uid, 'tasks', action.id)).catch(handleErrRef.current);
          s.scheduledBlocks
            .filter(b => b.todoTaskId === action.id)
            .forEach(b => deleteDoc(doc(db, 'users', uid, 'scheduledBlocks', b.id)).catch(handleErrRef.current));
        }
        break;
      }

      case 'TOGGLE_TASK_COMPLETE': {
        const task = s.tasks.find(t => t.id === action.id);
        if (!task || !uid) break;
        const completed = !task.completed;
        const updates = { completed, updatedAt: ts() };
        updateDoc(doc(db, 'users', uid, 'tasks', action.id), updates).catch(handleErrRef.current);
        s.scheduledBlocks
          .filter(b => b.todoTaskId === action.id)
          .forEach(b => updateDoc(doc(db, 'users', uid, 'scheduledBlocks', b.id), updates).catch(handleErrRef.current));
        setDoc(doc(db, 'users', uid, 'settings', 'data'),
          { lastCompletedTask: completed ? { ...task, completed } : null },
          { merge: true }).catch(handleErrRef.current);
        break;
      }

      case 'UNDO_LAST_COMPLETION': {
        const { lastCompletedTask } = s;
        if (!lastCompletedTask || !uid) break;
        const updates = { completed: false, updatedAt: ts() };
        if (s.tasks.some(t => t.id === lastCompletedTask.id)) updateDoc(doc(db, 'users', uid, 'tasks', lastCompletedTask.id), updates).catch(handleErrRef.current);
        s.scheduledBlocks
          .filter(b => b.todoTaskId === lastCompletedTask.id)
          .forEach(b => updateDoc(doc(db, 'users', uid, 'scheduledBlocks', b.id), updates).catch(handleErrRef.current));
        setDoc(doc(db, 'users', uid, 'settings', 'data'), { lastCompletedTask: null }, { merge: true }).catch(handleErrRef.current);
        break;
      }

      case 'REORDER_TASKS': {
        if (uid) {
          const plan = reorderPlan(s.tasks, action.orderedIds);
          if (plan.length) {
            const batch = writeBatch(db);
            const nowTs = ts();
            plan.forEach(({ id, sortIndex }) => batch.update(doc(db, 'users', uid, 'tasks', id), { sortIndex, updatedAt: nowTs }));
            batch.commit().catch(handleErrRef.current);
          }
        }
        break;
      }

      case 'ADD_SCHEDULED_BLOCK': {
        const block = newBlock(action);
        enriched = { ...action, block };
        if (uid) setDoc(doc(db, 'users', uid, 'scheduledBlocks', block.id), block).catch(handleErrRef.current);
        break;
      }

      case 'UPDATE_SCHEDULED_BLOCK': {
        const updates = withTitleCase(action.updates, 'title', toTitleCase);
        // A task due the day its block was on moves with the block. Left behind,
        // it would show as unscheduled and roll forward day after day.
        const block = s.scheduledBlocks.find(b => b.id === action.id);
        const task = block?.todoTaskId && updates.date && updates.date !== block.date
          ? s.tasks.find(t => t.id === block.todoTaskId) : null;
        const taskMove = task && movesWithBlock(task, block.date, updates.date, s.tasks)
          ? { id: task.id, date: updates.date } : null;
        enriched = { ...action, updates, taskMove };
        if (uid) {
          updateDoc(doc(db, 'users', uid, 'scheduledBlocks', action.id), updates).catch(handleErrRef.current);
          if (taskMove) {
            updateDoc(doc(db, 'users', uid, 'tasks', task.id), { assignedDate: taskMove.date, updatedAt: ts() })
              .catch(handleErrRef.current);
          }
        }
        break;
      }

      case 'DELETE_SCHEDULED_BLOCK': {
        if (uid) deleteDoc(doc(db, 'users', uid, 'scheduledBlocks', action.id)).catch(handleErrRef.current);
        break;
      }

      case 'TOGGLE_BLOCK_COMPLETE': {
        const block = s.scheduledBlocks.find(b => b.id === action.id);
        if (!block || !uid) break;
        const completed = !block.completed;
        const updates = { completed, updatedAt: ts() };
        updateDoc(doc(db, 'users', uid, 'scheduledBlocks', block.id), updates).catch(handleErrRef.current);
        // Its task may be gone: deleting a recurring item leaves its blocks.
        if (block.todoTaskId && s.tasks.some(t => t.id === block.todoTaskId)) {
          updateDoc(doc(db, 'users', uid, 'tasks', block.todoTaskId), updates).catch(handleErrRef.current);
          if (completed) {
            const linkedTask = s.tasks.find(t => t.id === block.todoTaskId);
            if (linkedTask) {
              setDoc(doc(db, 'users', uid, 'settings', 'data'),
                { lastCompletedTask: { ...linkedTask, completed } },
                { merge: true }).catch(handleErrRef.current);
            }
          }
        }
        break;
      }

      case 'ADD_RECURRING_TEMPLATE': {
        const template = {
          id: genId(), title: toTitleCase(action.title), notes: action.notes || '',
          recurrenceType: action.recurrenceType,
          dayOfWeek:             action.dayOfWeek             ?? null,
          dayOfMonth:            action.dayOfMonth            ?? null,
          monthlyMode:           action.monthlyMode           ?? null,
          monthlyWeekOccurrence: action.monthlyWeekOccurrence ?? null,
          customInterval:        action.customInterval        ?? null,
          customUnit:            action.customUnit            ?? null,
          startDate: action.startDate || null, endDate: action.endDate || null,
          anchorDate: today(),
          createdAt: ts(), updatedAt: ts(),
        };
        // Days already opened will not be generated again, so fill in this
        // template's own instances there. Past days are left as they were. Today
        // is always filled in: offline, another device may have opened it already.
        const base = nextSortIndex(s.tasks);
        const newTasks = [...new Set([...s.generatedDates, today()])]
          .filter(d => d >= today() && shouldRecurOnDate(template, d))
          .map((d, i) => newInstance(template, d, base + i));
        enriched = { ...action, template, newTasks };
        if (uid) setDoc(doc(db, 'users', uid, 'recurringTemplates', template.id), template).catch(handleErrRef.current);
        if (uid) {
          newTasks.forEach(t =>
            setDoc(doc(db, 'users', uid, 'tasks', t.id), t).catch(handleErrRef.current));
        }
        break;
      }

      case 'UPDATE_RECURRING_TEMPLATE': {
        const updates = withTitleCase(action.updates, 'title', toTitleCase);
        const before = s.recurringTemplates.find(t => t.id === action.id);
        if (!before) return action;
        const after = { ...before, ...updates };
        const plan = templateEditPlan({
          before, after, tasks: s.tasks, generatedDates: s.generatedDates, todayStr: today(),
          linkedTaskIds: new Set(s.scheduledBlocks.map(b => b.todoTaskId).filter(Boolean)),
        });
        const base = nextSortIndex(s.tasks);
        const newTasks = plan.addDates.map((d, i) => newInstance(after, d, base + i));
        const text = { title: after.title, notes: after.notes || '' };
        enriched = { ...action, updates, plan, newTasks, text };
        if (uid) {
          const taskRef = (id) => doc(db, 'users', uid, 'tasks', id);
          updateDoc(doc(db, 'users', uid, 'recurringTemplates', action.id), updates).catch(handleErrRef.current);
          // Sent one by one: an instance deleted elsewhere fails to update, and in
          // a batch that would throw away the whole edit.
          plan.removeIds.forEach(id => deleteDoc(taskRef(id)).catch(handleErrRef.current));
          plan.renameIds.forEach(id => updateDoc(taskRef(id), { ...text, updatedAt: ts() })
            .catch(e => { if (e?.code !== 'not-found') handleErrRef.current(e); }));
          newTasks.forEach(t => setDoc(taskRef(t.id), t).catch(handleErrRef.current));
        }
        break;
      }

      case 'DELETE_RECURRING_TEMPLATE': {
        if (uid) {
          deleteDoc(doc(db, 'users', uid, 'recurringTemplates', action.id)).catch(handleErrRef.current);
          s.tasks
            .filter(t => t.recurringTemplateId === action.id)
            .forEach(t => deleteDoc(doc(db, 'users', uid, 'tasks', t.id)).catch(handleErrRef.current));
        }
        break;
      }

      case 'ADD_NOTE': {
        const note = newNote(action);
        enriched = { ...action, note };
        if (uid) setDoc(doc(db, 'users', uid, 'notes', note.id), note).catch(handleErrRef.current);
        break;
      }

      case 'UPDATE_NOTE': {
        const updates = withTitleCase(action.updates, 'body', titleCaseNote);
        enriched = { ...action, updates };
        if (uid) updateDoc(doc(db, 'users', uid, 'notes', action.id), updates).catch(handleErrRef.current);
        break;
      }

      case 'MARK_NOTES_READ': {
        // Deliberately leaves updatedAt alone — reading a note is not editing it.
        const unread = s.notes.filter(n => n.unread);
        if (uid && unread.length) {
          const batch = writeBatch(db);
          unread.forEach(n => batch.update(doc(db, 'users', uid, 'notes', n.id), { unread: false }));
          batch.commit().catch(handleErrRef.current);
        }
        break;
      }

      case 'DELETE_NOTE': {
        if (uid) deleteDoc(doc(db, 'users', uid, 'notes', action.id)).catch(handleErrRef.current);
        break;
      }

      case 'ADD_PROJECT': {
        const parentId = action.parentId || null;
        const project = {
          id: genId(), name: toTitleCase(action.name.trim()), parentId,
          sortIndex: nextFolderIndex(s.projects, parentId),
          createdAt: ts(), updatedAt: ts(),
        };
        enriched = { ...action, project };
        if (uid) setDoc(doc(db, 'users', uid, 'projects', project.id), project).catch(handleErrRef.current);
        break;
      }

      case 'UPDATE_PROJECT': {
        const current = s.projects.find(p => p.id === action.id);
        if (!current) return action;
        const updates = withTitleCase(action.updates, 'name', toTitleCase);
        // Moving into another folder puts it at the end of its new siblings.
        if ('parentId' in updates && (updates.parentId || null) !== (current.parentId || null)) {
          updates.parentId = updates.parentId || null;
          updates.sortIndex = nextFolderIndex(s.projects, updates.parentId);
        }
        enriched = { ...action, updates };
        if (uid) updateDoc(doc(db, 'users', uid, 'projects', action.id), updates).catch(handleErrRef.current);
        break;
      }

      case 'DELETE_PROJECT': {
        // Takes its subfolders with it; their notes move back to the Notes tab.
        const removedIds = [...descendantIds(s.projects, action.id)];
        enriched = { ...action, removedIds };
        if (uid) {
          const gone = new Set(removedIds);
          const nowTs = ts();
          const batch = writeBatch(db);
          removedIds.forEach(id => batch.delete(doc(db, 'users', uid, 'projects', id)));
          s.notes
            .filter(n => gone.has(n.projectId))
            .forEach(n => batch.update(doc(db, 'users', uid, 'notes', n.id), { projectId: null, updatedAt: nowTs }));
          batch.commit().catch(handleErrRef.current);
        }
        break;
      }

      case 'REORDER_PROJECTS': {
        if (uid) {
          const byId = new Map(s.projects.map(p => [p.id, p]));
          const moved = action.orderedIds
            .map((id, sortIndex) => ({ id, sortIndex }))
            .filter(({ id, sortIndex }) => byId.has(id) && byId.get(id).sortIndex !== sortIndex);
          if (moved.length) {
            const batch = writeBatch(db);
            moved.forEach(({ id, sortIndex }) =>
              batch.update(doc(db, 'users', uid, 'projects', id), { sortIndex }));
            batch.commit().catch(handleErrRef.current);
          }
        }
        break;
      }

      case 'GENERATE_RECURRING_FOR_DATE': {
        // Nothing is shown until the server has it; the listeners then bring it in.
        const { dateStr } = action;
        if (!uid || s.generatedDates.includes(dateStr) || generatingRef.current.has(dateStr)) return action;
        generatingRef.current.add(dateStr);
        createInstances(uid, dateStr, nextSortIndex(s.tasks))
          // Offline is normal; CalendarPage asks again while the day is open.
          .catch(e => { if (e?.code !== 'unavailable') handleErrRef.current(e); })
          .finally(() => generatingRef.current.delete(dateStr));
        return action;
      }
    }

    baseDispatch(enriched);
    // Handed back so a caller that has to link two new docs together — a note
    // becoming a task and a time block at once — can read the id that was
    // generated for it here.
    return enriched;
  }, [uid]);

  // Subscribe to Firestore collections. Nothing waits on the network here, so
  // the saved copy shows straight away when starting offline.
  useEffect(() => {
    settingsReadyRef.current = false;
    generatingRef.current = new Set();
    if (!uid) {
      baseDispatch({ type: 'RESET' });
      return;
    }

    let cancelled = false;
    let settingsFirstFired = false;

    // A read failure (expired token, revoked permission, quota) otherwise surfaces as an
    // unhandled rejection and the UI just silently stops updating.
    const onReadError = (e) => {
      if (!cancelled) handleErrRef.current(e);
    };
    const listen = (name, toAction) =>
      onSnapshot(collection(db, 'users', uid, name), snap => {
        if (!cancelled) baseDispatch(toAction(snap.docs.map(d => d.data())));
      }, onReadError);

    const unsubs = [
      listen('tasks', tasks => ({ type: 'SET_TASKS', tasks })),
      listen('scheduledBlocks', scheduledBlocks => ({ type: 'SET_SCHEDULED_BLOCKS', scheduledBlocks })),
      listen('recurringTemplates', recurringTemplates => ({ type: 'SET_RECURRING_TEMPLATES', recurringTemplates })),
      listen('notes', notes => ({ type: 'SET_NOTES', notes })),
      listen('projects', projects => ({ type: 'SET_PROJECTS', projects })),
      onSnapshot(doc(db, 'users', uid, 'settings', 'data'), snap => {
        if (cancelled) return;
        const settings = snap.exists() ? snap.data() : {};
        if (snap.exists()) {
          baseDispatch({ type: 'SET_SETTINGS', settings, hydrate: !settingsFirstFired });
        }
        settingsReadyRef.current = true;
        if (!settingsFirstFired) {
          settingsFirstFired = true;
          if ((settings.titleCaseVersion ?? 0) < TITLE_CASE_VERSION) {
            convertSavedTitles(uid).catch(onReadError);
          }
        }
      }, onReadError),
    ];

    return () => {
      cancelled = true;
      unsubs.forEach(u => u());
    };
  }, [uid]);

  // Start of day: roll unfinished tasks forward, carry unfinished blocks into the
  // same slot today, prune stale recurring instances and create today's.
  //
  // Always works from the server's copy, never the one saved on this device. That
  // copy can be days old, and writing from it undid changes made elsewhere. With
  // no connection it waits, and tries again once there is one.
  //
  // Runs on load, on a midnight timer when the app stays open, and whenever the
  // tab/PWA regains visibility or focus — mobile browsers freeze long timers, so
  // the timer alone is unreliable.
  useEffect(() => {
    if (!uid) return;

    let cancelled = false;
    let running = false;
    let migrated = false;
    let doneFor = null;     // the day already started
    let shownFor = today(); // the day the screen was last reset for
    let midnightTimer;
    let retryTimer;

    const startDay = async () => {
      const todayStr = today();
      if (running || doneFor === todayStr) return;
      running = true;
      clearTimeout(retryTimer);
      try {
        if (!migrated) { await migrateLegacy(uid); migrated = true; }
        const [tasks, blocks, templates, settingsDocs] = await Promise.all([
          readAll(uid, 'tasks'), readAll(uid, 'scheduledBlocks'), readAll(uid, 'recurringTemplates'),
          readServer(uid, 'settings'),
        ]);
        if (cancelled) return;
        const settings = settingsDocs.find(d => d.id === 'data')?.data() || {};

        const next = asOfToday({
          tasks, blocks, templates, todayStr, lastBlockCarryDate: settings.lastBlockCarryDate,
        });
        // No template means an orphan; leave it alone rather than delete live data.
        const typeOf = new Map(templates.map(t => [t.id, t.recurrenceType]));
        const cutoff = dateDaysAgo(STALE_RECURRING_DAYS);
        const stale = tasks.filter(t =>
          t.recurringTemplateId && t.assignedDate && t.assignedDate < cutoff && !t.completed
          && typeOf.has(t.recurringTemplateId) && !ROLLOVER_TYPES.has(typeOf.get(t.recurringTemplateId)));
        const doomed = new Set([...stale.map(t => t.id), ...next.duplicates]);
        const kept = next.tasks.filter(t => !doomed.has(t.id));
        const generate = !(settings.generatedDates || []).includes(todayStr);
        const base = nextSortIndex(kept);
        const created = generate
          ? templatesNeedingInstance(templates, kept, todayStr).map((t, i) => newInstance(t, todayStr, base + i))
          : [];

        if (doomed.size || next.rolled.size || next.carried.size || generate
          || settings.lastBlockCarryDate !== todayStr) {
          const nowTs = ts();
          const ref = (name, id) => doc(db, 'users', uid, name, id);
          const taskById = new Map(tasks.map(t => [t.id, t]));
          const blockById = new Map(blocks.map(b => [b.id, b]));
          // A transaction, for the reasons given at createInstances. Anything that
          // changed since it was read above is left alone.
          await runTransaction(db, async tx => {
            const readDocs = (name, ids) => Promise.all(ids.map(id => tx.get(ref(name, id))));
            const taskIds = [...new Set([...doomed, ...next.rolled])];
            const blockIds = [...next.carried];
            const [settingsNow, taskDocs, blockDocs, found] = await Promise.all([
              tx.get(ref('settings', 'data')), readDocs('tasks', taskIds), readDocs('scheduledBlocks', blockIds),
              readDocs('tasks', created.map(t => t.id)),
            ]);
            const same = (snap, was, field) => snap.exists()
              && Boolean(snap.data().completed) === Boolean(was.completed) && snap.data()[field] === was[field];
            taskIds.forEach((id, i) => {
              if (!same(taskDocs[i], taskById.get(id), 'assignedDate')) return;
              if (doomed.has(id)) tx.delete(ref('tasks', id));
              else tx.update(ref('tasks', id), { assignedDate: todayStr, updatedAt: nowTs });
            });
            // Moved rather than copied: a copy would leave two blocks linked to the
            // same task, and ticking one would not tick the other.
            blockIds.forEach((id, i) => {
              if (same(blockDocs[i], blockById.get(id), 'date')) {
                tx.update(ref('scheduledBlocks', id), { date: todayStr, updatedAt: nowTs });
              }
            });
            const create = generate && !(settingsNow.data()?.generatedDates || []).includes(todayStr);
            if (create) {
              created.forEach((t, i) => { if (!found[i].exists()) tx.set(ref('tasks', t.id), t); });
            }
            // Stamped together with the moves, so a failure retries the whole
            // window next time instead of skipping it.
            tx.set(ref('settings', 'data'), {
              lastBlockCarryDate: todayStr,
              ...(create ? { generatedDates: arrayUnion(todayStr) } : {}),
            }, { merge: true });
          });
        }
        doneFor = todayStr;
        if (!cancelled) baseDispatch({ type: 'DAY_READY', date: todayStr });
      } catch (e) {
        if (cancelled) return;
        // Being offline is normal and nothing is lost, so it is not reported.
        if (e?.code !== 'unavailable') handleErrRef.current(e);
        retryTimer = setTimeout(startDay, 60000);
      } finally {
        running = false;
      }
    };

    const onWake = () => {
      if (document.visibilityState === 'hidden') return;
      if (shownFor !== today()) {
        shownFor = today();
        baseDispatch({ type: 'NEW_DAY' });
        schedule(); // re-arm for the new day
      }
      startDay();
    };

    const schedule = () => {
      clearTimeout(midnightTimer);
      const n = new Date();
      const midnight = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5);
      midnightTimer = setTimeout(() => {
        shownFor = today();
        baseDispatch({ type: 'NEW_DAY' });
        startDay();
        schedule();
      }, midnight - n);
    };

    schedule();
    startDay();
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('online', startDay);

    return () => {
      cancelled = true;
      clearTimeout(midnightTimer);
      clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', startDay);
    };
  }, [uid]);

  // Debounced save of navigation/UI settings (not covered by per-action writes)
  useEffect(() => {
    if (!uid || !settingsReadyRef.current) return;
    const timer = setTimeout(() => {
      setDoc(doc(db, 'users', uid, 'settings', 'data'), {
        calendarMonth: state.calendarMonth,
        calendarYear: state.calendarYear,
        lastVisitDate: state.lastVisitDate,
        showCompletedTasks: state.showCompletedTasks,
        lastCompletedTask: state.lastCompletedTask,
        currentPlannerDate: state.currentPlannerDate,
        plannerView: state.plannerView,
      }, { merge: true }).catch(handleErrRef.current);
    }, 1000);
    return () => clearTimeout(timer);
  }, [
    uid,
    state.calendarMonth,
    state.calendarYear,
    state.lastVisitDate,
    state.showCompletedTasks,
    state.lastCompletedTask,
    state.currentPlannerDate,
    state.plannerView,
  ]);

  return <AppContext.Provider value={{ state, dispatch, networkError }}>{children}</AppContext.Provider>;
}

export const useApp = () => useContext(AppContext);
