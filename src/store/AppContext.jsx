import React, { createContext, useContext, useReducer, useEffect, useCallback, useRef, useState } from 'react';
import {
  doc, collection,
  setDoc, updateDoc, deleteDoc, writeBatch, arrayUnion, getDoc, getDocs,
  onSnapshot,
} from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from './AuthContext';
import { today, formatDate, addDays } from '../utils/dateUtils';
import { templatesNeedingInstance } from '../utils/recurringUtils';
import { reorderPlan, duplicateRecurringIds, blocksToCarry } from '../utils/taskUtils';
import { descendantIds, nextFolderIndex } from '../utils/projectUtils';
import { toTitleCase, titleCaseNote, TITLE_CASE_VERSION } from '../utils/titleCase';

const genId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
const ts = () => new Date().toISOString();


// Recurrence types whose incomplete instances roll forward to today.
// daily/weekdays/weekends deliberately don't roll — a missed day is just missed.
// 'custom' does roll: it spans weeks or months, so an instance left undone
// would otherwise be pruned before its next occurrence ever came round.
const ROLLOVER_TYPES = new Set(['weekly', 'biweekly', 'monthly', 'custom']);
// Non-rolling recurring instances are deleted once older than this, so they
// don't accumulate in Firestore (and in memory) forever.
const STALE_RECURRING_DAYS = 14;

const dateDaysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return formatDate(d);
};

// Edits get the same Title Case as new items, but only when the edit touches
// that field — completing or moving an item leaves its text alone.
const withTitleCase = (updates, field, fn) => ({
  ...updates,
  ...(typeof updates[field] === 'string' ? { [field]: fn(updates[field]) } : {}),
  updatedAt: ts(),
});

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

// Next sortIndex that can't collide with an existing one.
// (tasks.length collides as soon as anything has been deleted.)
const nextSortIndex = (tasks) =>
  tasks.reduce((max, t) => Math.max(max, t.sortIndex ?? -1), -1) + 1;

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
  recurringTemplatesLoaded: false,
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
  if (!hydrate) return merged;
  if ((incomingVisit ?? state.lastVisitDate) !== todayStr) {
    return { ...merged, currentPlannerDate: null, lastVisitDate: todayStr, lastCompletedTask: null };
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
      return { ...state, recurringTemplates: action.recurringTemplates, recurringTemplatesLoaded: true };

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
        generatedDates: action.generatedDates ?? state.generatedDates,
      };

    case 'UPDATE_RECURRING_TEMPLATE':
      return {
        ...state,
        recurringTemplates: state.recurringTemplates.map(t =>
          t.id === action.id ? { ...t, ...action.updates, updatedAt: ts() } : t
        ),
        generatedDates: action.generatedDates ?? state.generatedDates,
      };

    case 'DELETE_RECURRING_TEMPLATE':
      return {
        ...state,
        recurringTemplates: state.recurringTemplates.filter(t => t.id !== action.id),
        tasks: state.tasks.filter(t => t.recurringTemplateId !== action.id),
      };

    case 'GENERATE_RECURRING_FOR_DATE': {
      if (state.generatedDates.includes(action.dateStr) || !action.newTasks) return state;
      return {
        ...state,
        tasks: [...state.tasks, ...action.newTasks],
        generatedDates: [...state.generatedDates, action.dateStr],
      };
    }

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
      return { ...state, currentPlannerDate: null, lastVisitDate: today(), lastCompletedTask: null };

    case 'DAY_TRANSITION': {
      const rolled = new Set(action.rolledIds);
      const pruned = new Set(action.prunedIds);
      const carried = new Set(action.carriedBlockIds);
      return {
        ...state,
        tasks: state.tasks
          .filter(t => !pruned.has(t.id))
          .map(t => rolled.has(t.id) ? { ...t, assignedDate: action.toDate, updatedAt: ts() } : t),
        scheduledBlocks: carried.size
          ? state.scheduledBlocks.map(b => carried.has(b.id) ? { ...b, date: action.toDate, updatedAt: ts() } : b)
          : state.scheduledBlocks,
        lastBlockCarryDate: action.toDate,
      };
    }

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
  const cachedTasksRef = useRef([]);
  const cachedTemplatesRef = useRef([]);
  const cachedBlocksRef = useRef([]);
  const lastTransitionDateRef = useRef(today());
  // Dates generation has already been kicked off for, tracked synchronously.
  // Two effects can dispatch for the same date in one commit — the provider
  // one for today and CalendarPage for the open day, which is the same date
  // whenever today is on screen. Both would read the same pre-update state
  // and each write a full set of task docs; the reducer would drop the second
  // but the writes had already landed, so the duplicates came back on the
  // next snapshot.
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
        const task = {
          id: genId(), title: toTitleCase(action.title), notes: action.notes || '',
          completed: false, assignedDate: action.assignedDate || null,
          recurringTemplateId: action.recurringTemplateId || null,
          priority: action.priority || null,
          sortIndex: nextSortIndex(s.tasks),
          createdAt: ts(), updatedAt: ts(),
        };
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
        updateDoc(doc(db, 'users', uid, 'tasks', lastCompletedTask.id), updates).catch(handleErrRef.current);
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
        // An all-day block gets explicit nulls for its times: Firestore rejects
        // undefined, and a stray clock value would put it back on the grid.
        const allDay = Boolean(action.allDay);
        const block = {
          id: genId(), title: toTitleCase(action.title), notes: action.notes || '',
          completed: false, date: action.date, allDay,
          startTime: allDay ? null : action.startTime,
          endTime: allDay ? null : action.endTime,
          todoTaskId: action.todoTaskId || null,
          createdAt: ts(), updatedAt: ts(),
        };
        enriched = { ...action, block };
        if (uid) setDoc(doc(db, 'users', uid, 'scheduledBlocks', block.id), block).catch(handleErrRef.current);
        break;
      }

      case 'UPDATE_SCHEDULED_BLOCK': {
        const updates = withTitleCase(action.updates, 'title', toTitleCase);
        enriched = { ...action, updates };
        if (uid) updateDoc(doc(db, 'users', uid, 'scheduledBlocks', action.id), updates).catch(handleErrRef.current);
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
        if (block.todoTaskId) {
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
          createdAt: ts(), updatedAt: ts(),
        };
        enriched = { ...action, template };
        if (uid) setDoc(doc(db, 'users', uid, 'recurringTemplates', template.id), template).catch(handleErrRef.current);
        // Every date already visited was stamped as generated, and that stamp is
        // what stops it being generated again — so a template added today would
        // never appear on any of them. Drop the stamps from today forward; past
        // days keep theirs so history is not rewritten. Generation itself skips
        // templates that already have an instance, so nothing duplicates.
        const keptDates = s.generatedDates.filter(d => d < today());
        for (const d of [...generatingRef.current]) {
          if (d >= today()) generatingRef.current.delete(d);
        }
        if (keptDates.length !== s.generatedDates.length) {
          enriched = { ...enriched, generatedDates: keptDates };
          if (uid) {
            setDoc(doc(db, 'users', uid, 'settings', 'data'),
              { generatedDates: keptDates }, { merge: true }).catch(handleErrRef.current);
          }
        }
        break;
      }

      case 'UPDATE_RECURRING_TEMPLATE': {
        const updates = withTitleCase(action.updates, 'title', toTitleCase);
        enriched = { ...action, updates };
        if (uid) updateDoc(doc(db, 'users', uid, 'recurringTemplates', action.id), updates).catch(handleErrRef.current);
        // Every date already visited was stamped as generated, and that stamp is
        // what stops it being generated again — so a template added today would
        // never appear on any of them. Drop the stamps from today forward; past
        // days keep theirs so history is not rewritten. Generation itself skips
        // templates that already have an instance, so nothing duplicates.
        const keptDates = s.generatedDates.filter(d => d < today());
        for (const d of [...generatingRef.current]) {
          if (d >= today()) generatingRef.current.delete(d);
        }
        if (keptDates.length !== s.generatedDates.length) {
          enriched = { ...enriched, generatedDates: keptDates };
          if (uid) {
            setDoc(doc(db, 'users', uid, 'settings', 'data'),
              { generatedDates: keptDates }, { merge: true }).catch(handleErrRef.current);
          }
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
        const note = {
          id: genId(), body: titleCaseNote(action.body || ''),
          projectId: action.projectId || null,
          createdAt: ts(), updatedAt: ts(),
        };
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
        if (s.generatedDates.includes(action.dateStr)) break; // reducer also guards; skip Firestore write
        // Already generated by this session. Must not fall through to the reducer: it would
        // get no newTasks and throw spreading undefined, which blanked the app behind the
        // error screen. That happens whenever the date leaves generatedDates while this ref
        // still holds it — another device editing a template rewrites the list, and a phone
        // PWA resumed from the background picks up that snapshot on open.
        if (generatingRef.current.has(action.dateStr)) return action;
        generatingRef.current.add(action.dateStr);
        const base = nextSortIndex(s.tasks);
        const newTasks = templatesNeedingInstance(s.recurringTemplates, s.tasks, action.dateStr)
          .map((tmpl, i) => ({
            id: genId(), title: tmpl.title, notes: tmpl.notes, completed: false,
            assignedDate: action.dateStr, recurringTemplateId: tmpl.id,
            sortIndex: base + i,
            createdAt: ts(), updatedAt: ts(),
          }));
        enriched = { ...action, newTasks };
        if (uid) {
          newTasks.forEach(task =>
            setDoc(doc(db, 'users', uid, 'tasks', task.id), task).catch(handleErrRef.current)
          );
          // Use arrayUnion so this is atomic and idempotent
          setDoc(doc(db, 'users', uid, 'settings', 'data'),
            { generatedDates: arrayUnion(action.dateStr) },
            { merge: true }).catch(handleErrRef.current);
        }
        break;
      }
    }

    baseDispatch(enriched);
    // Handed back so a caller that has to link two new docs together — a note
    // becoming a task and a time block at once — can read the id that was
    // generated for it here.
    return enriched;
  }, [uid]);

  // Roll incomplete dated tasks forward to today, carry unfinished time blocks
  // and all-day items into the same slot today, and prune stale non-rolling
  // recurring instances. Safe to call repeatedly — it no-ops when there's nothing to do.
  // `lastBlockCarryDate` comes from settings: the last day blocks were carried.
  const runDayTransition = useCallback((tasks, templates, blocks = [], lastBlockCarryDate = null) => {
    if (!uid) return;
    const todayStr = today();
    const carryFrom = lastBlockCarryDate || addDays(todayStr, -1);
    const toCarry = blocksToCarry(blocks, todayStr, carryFrom);
    const needsCarryStamp = lastBlockCarryDate !== todayStr;
    const templateMap = Object.fromEntries(templates.map(t => [t.id, t]));
    const cutoff = dateDaysAgo(STALE_RECURRING_DAYS);

    const toRoll = [];
    const toPrune = [];
    tasks.forEach(t => {
      if (!t.assignedDate || t.assignedDate >= todayStr || t.completed) return;
      if (!t.recurringTemplateId) { toRoll.push(t); return; }
      const tmpl = templateMap[t.recurringTemplateId];
      // No template means either an orphan or templates haven't loaded yet — leave it alone
      // rather than risk deleting live data.
      if (!tmpl) return;
      if (ROLLOVER_TYPES.has(tmpl.recurrenceType)) { toRoll.push(t); return; }
      if (t.assignedDate < cutoff) toPrune.push(t);
    });

    // Same template, same date, more than once — see duplicateRecurringIds.
    const linkedTaskIds = new Set(blocks.filter(b => b.todoTaskId).map(b => b.todoTaskId));
    const duplicateIds = duplicateRecurringIds(tasks, linkedTaskIds);

    if (toRoll.length === 0 && toPrune.length === 0 && duplicateIds.length === 0
      && toCarry.length === 0 && !needsCarryStamp) return;

    const nowTs = ts();
    const batch = writeBatch(db);
    toRoll.forEach(t =>
      batch.update(doc(db, 'users', uid, 'tasks', t.id), { assignedDate: todayStr, updatedAt: nowTs })
    );
    toPrune.forEach(t => batch.delete(doc(db, 'users', uid, 'tasks', t.id)));
    duplicateIds.forEach(id => batch.delete(doc(db, 'users', uid, 'tasks', id)));
    // Moved rather than copied: a copy would leave two blocks linked to the
    // same task, and ticking one would not tick the other. Start/end times are
    // left as they were, so each lands in the same slot today.
    toCarry.forEach(b =>
      batch.update(doc(db, 'users', uid, 'scheduledBlocks', b.id), { date: todayStr, updatedAt: nowTs })
    );
    // Stamped in the same batch as the moves, so a failed commit retries the
    // whole window next time instead of skipping it.
    batch.set(doc(db, 'users', uid, 'settings', 'data'), { lastBlockCarryDate: todayStr }, { merge: true });
    batch.commit().catch(handleErrRef.current);

    baseDispatch({
      type: 'DAY_TRANSITION',
      rolledIds: toRoll.map(t => t.id),
      prunedIds: [...toPrune.map(t => t.id), ...duplicateIds],
      carriedBlockIds: toCarry.map(b => b.id),
      toDate: todayStr,
    });
  }, [uid]);

  // Subscribe to Firestore collections; migrate old plannerState doc if present
  useEffect(() => {
    if (!uid) {
      settingsReadyRef.current = false;
      generatingRef.current = new Set();
      baseDispatch({ type: 'RESET' });
      return;
    }

    settingsReadyRef.current = false;
    let cancelled = false;
    let unsubs = [];

    const init = async () => {
      // One-time migration from old single-document format
      const oldSnap = await getDoc(doc(db, 'users', uid, 'data', 'plannerState'));
      if (cancelled) return;

      if (oldSnap.exists()) {
        const old = oldSnap.data();
        const batch = writeBatch(db);
        (old.tasks || []).forEach((t, i) =>
          batch.set(doc(db, 'users', uid, 'tasks', t.id), { ...t, sortIndex: i })
        );
        (old.scheduledBlocks || []).forEach(b =>
          batch.set(doc(db, 'users', uid, 'scheduledBlocks', b.id), b)
        );
        (old.recurringTemplates || []).forEach(t =>
          batch.set(doc(db, 'users', uid, 'recurringTemplates', t.id), t)
        );
        batch.set(doc(db, 'users', uid, 'settings', 'data'), {
          generatedDates: old.generatedDates || [],
          calendarMonth: old.calendarMonth ?? new Date().getMonth(),
          calendarYear: old.calendarYear ?? new Date().getFullYear(),
          lastVisitDate: old.lastVisitDate ?? today(),
          showCompletedTasks: old.showCompletedTasks ?? false,
          lastCompletedTask: old.lastCompletedTask ?? null,
        });
        batch.delete(doc(db, 'users', uid, 'data', 'plannerState'));
        await batch.commit();
        if (cancelled) return;
      }

      // Rollover coordination: wait for settings + tasks + templates first-fire
      let settingsFirstFired = false;
      let tasksFirstFired = false;
      let templatesFirstFired = false;
      let blocksFirstFired = false;
      let cachedTasks = [];
      let cachedTemplates = [];
      let cachedBlocks = [];
      let cachedSettings = {};

      const tryRollover = () => {
        if (!settingsFirstFired || !tasksFirstFired || !templatesFirstFired || !blocksFirstFired) return;
        lastTransitionDateRef.current = today();
        runDayTransition(cachedTasks, cachedTemplates, cachedBlocks, cachedSettings.lastBlockCarryDate);
      };

      // A read failure (expired token, revoked permission, quota) otherwise surfaces as an
      // unhandled rejection and the UI just silently stops updating.
      const onReadError = (e) => {
        if (!cancelled) handleErrRef.current(e);
      };

      // Real-time listeners for all data collections
      unsubs = [
        onSnapshot(collection(db, 'users', uid, 'tasks'), snap => {
          if (cancelled) return;
          cachedTasks = snap.docs.map(d => d.data());
          cachedTasksRef.current = cachedTasks;
          baseDispatch({ type: 'SET_TASKS', tasks: cachedTasks });
          if (!tasksFirstFired) { tasksFirstFired = true; tryRollover(); }
        }, onReadError),
        onSnapshot(collection(db, 'users', uid, 'scheduledBlocks'), snap => {
          if (cancelled) return;
          cachedBlocks = snap.docs.map(d => d.data());
          cachedBlocksRef.current = cachedBlocks;
          baseDispatch({ type: 'SET_SCHEDULED_BLOCKS', scheduledBlocks: cachedBlocks });
          if (!blocksFirstFired) { blocksFirstFired = true; tryRollover(); }
        }, onReadError),
        onSnapshot(collection(db, 'users', uid, 'recurringTemplates'), snap => {
          if (cancelled) return;
          cachedTemplates = snap.docs.map(d => d.data());
          cachedTemplatesRef.current = cachedTemplates;
          baseDispatch({ type: 'SET_RECURRING_TEMPLATES', recurringTemplates: cachedTemplates });
          if (!templatesFirstFired) { templatesFirstFired = true; tryRollover(); }
        }, onReadError),
        onSnapshot(collection(db, 'users', uid, 'notes'), snap => {
          if (!cancelled)
            baseDispatch({ type: 'SET_NOTES', notes: snap.docs.map(d => d.data()) });
        }, onReadError),
        onSnapshot(collection(db, 'users', uid, 'projects'), snap => {
          if (!cancelled)
            baseDispatch({ type: 'SET_PROJECTS', projects: snap.docs.map(d => d.data()) });
        }, onReadError),
        onSnapshot(doc(db, 'users', uid, 'settings', 'data'), snap => {
          if (cancelled) return;
          const isFirst = !settingsFirstFired;
          if (snap.exists()) {
            cachedSettings = snap.data();
            baseDispatch({ type: 'SET_SETTINGS', settings: cachedSettings, hydrate: isFirst });
          }
          settingsReadyRef.current = true;
          if (isFirst) {
            settingsFirstFired = true;
            tryRollover();
            if ((cachedSettings.titleCaseVersion ?? 0) < TITLE_CASE_VERSION) {
              convertSavedTitles(uid).catch(onReadError);
            }
          }
        }, onReadError),
      ];
    };

    init().catch(handleErrRef.current);

    return () => {
      cancelled = true;
      unsubs.forEach(u => u());
    };
  }, [uid, runDayTransition]);

  // Day transition: roll tasks over and generate recurring instances when the date changes.
  // Fires on a midnight timer when the app stays open, and again whenever the tab/PWA regains
  // visibility or focus — mobile browsers freeze long timers, so the timer alone is unreliable.
  useEffect(() => {
    if (!uid) return;

    let timer;

    const runTransition = () => {
      const todayStr = today();
      lastTransitionDateRef.current = todayStr;
      baseDispatch({ type: 'NEW_DAY' });
      runDayTransition(cachedTasksRef.current, cachedTemplatesRef.current, cachedBlocksRef.current,
        stateRef.current.lastBlockCarryDate);
      dispatch({ type: 'GENERATE_RECURRING_FOR_DATE', dateStr: todayStr });
    };

    const schedule = () => {
      const n = new Date();
      const midnight = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5);
      timer = setTimeout(() => { runTransition(); schedule(); }, midnight - n);
    };
    schedule();

    const onWake = () => {
      if (document.visibilityState === 'hidden') return;
      if (lastTransitionDateRef.current === today()) return; // still the same day
      clearTimeout(timer);
      runTransition();
      schedule(); // re-arm for the new day
    };

    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [uid, runDayTransition, dispatch]);

  // Today's instances used to be created only by opening today's planner: the
  // midnight timer needs the app left open, and the wake handler returns early
  // when the date has not changed. So the app could sit on the calendar all day
  // with nothing generated. Runs after render, so the dispatch wrapper reads a
  // settled state rather than the snapshot that is still being applied.
  useEffect(() => {
    if (!uid || !state.recurringTemplatesLoaded) return;
    const todayStr = today();
    if (state.generatedDates.includes(todayStr)) return;
    dispatch({ type: 'GENERATE_RECURRING_FOR_DATE', dateStr: todayStr });
  }, [uid, state.recurringTemplatesLoaded, state.generatedDates, dispatch]);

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
