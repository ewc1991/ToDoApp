// POST /api/mcp — lets Claude read and change the planner (see MCP.md).
//
// A remote MCP server over Streamable HTTP. Stateless: serverless instances
// share no memory, so each request gets its own server. Claude opens with the
// 2026-07-28 protocol and other clients may use an older one; both are served.
// Delete tools take one id at a time; there is deliberately no bulk delete.
//
// Env (alongside FIREBASE_SERVICE_ACCOUNT and NOTES_USER_UID):
//   MCP_SECRET  shared secret, sent by Claude as a bearer token
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { userDoc, secretMatches } from './_firebase.js';
import { TIME_ZONE } from './_time.js';
import * as planner from './_planner.js';

const isRealDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, 'Not a real date')
  .describe('Date as YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe('24-hour time as HH:MM');
const title = z.string().trim().min(1).max(500);
const notes = z.string().max(10_000);
const id = z.string().regex(/^[^/]{1,200}$/).refine(s => s !== '.' && s !== '..');

const READ = { readOnlyHint: true, openWorldHint: false };
const ADD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const EDIT = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  ['get_schedule', planner.getSchedule, READ,
    'Show the planner for one or more days: time blocks, all-day items and tasks due. Also returns today\'s date. Unfinished items from earlier days appear under today. Titles in recurring_not_created_yet have no id and cannot be changed until the app is opened on that day.',
    { start_date: date.optional().describe('First day, YYYY-MM-DD. Defaults to today.'), days: z.number().int().min(1).max(31).optional() }],
  ['list_tasks', planner.listTasks, READ,
    'List or search to-do tasks and get their ids. Defaults to open tasks of any date. "today" leaves out unfinished tasks from earlier days, which are "overdue" here; to see everything on today, use get_schedule. Daily items missed on earlier days are left out.',
    {
      status: z.enum(['open', 'completed', 'all']).optional(),
      when: z.enum(['any', 'today', 'overdue', 'upcoming', 'no_date']).optional(),
      query: z.string().max(200).optional().describe('Text to find in the title or notes'),
      limit: z.number().int().min(1).max(200).optional(),
    }],
  ['add_task', planner.addTask, ADD,
    'Add a to-do task. To give it a time as well, call add_block afterwards with the returned id as task_id.',
    { title, notes: notes.optional(), date: date.optional().describe('Due date, YYYY-MM-DD. Leave out for no date.'), high_priority: z.boolean().optional() }],
  ['update_task', planner.updateTask, EDIT,
    'Change a task\'s title, notes, date or priority. Only the fields given are changed. A time block made from the task is not moved; use update_block for that.',
    { task_id: id, title: title.optional(), notes: notes.optional(), date: date.nullable().optional().describe('YYYY-MM-DD, or null to remove the date'), high_priority: z.boolean().optional() }],
  ['set_task_completed', planner.setTaskCompleted, EDIT,
    'Mark a task completed or not completed. Its time blocks are updated too.',
    { task_id: id, completed: z.boolean() }],
  ['add_block', planner.addBlock, ADD,
    'Put something on the calendar, at a time or all day. Pass task_id to schedule an existing task, or title for a new item. End defaults to 30 minutes after start.',
    { title: title.optional(), task_id: id.optional(), date, start: time.optional(), end: time.optional(), all_day: z.boolean().optional(), notes: notes.optional() }],
  ['update_block', planner.updateBlock, EDIT,
    'Move or edit a calendar block. Only the fields given are changed; changing only the start keeps the length.',
    { block_id: id, title: title.optional(), notes: notes.optional(), date: date.optional(), start: time.optional(), end: time.optional(), all_day: z.boolean().optional() }],
  ['set_block_completed', planner.setBlockCompleted, EDIT,
    'Mark a calendar block completed or not completed. The task it came from is updated too.',
    { block_id: id, completed: z.boolean() }],
  ['add_note', planner.addNote, ADD,
    'Save a note. The first line acts as its title.',
    { body: z.string().trim().min(1).max(10_000) }],
  ['search_notes', planner.searchNotes, READ,
    'Search saved notes, newest first. Leave out query for the most recent ones. Long notes are shortened and marked truncated; use get_note for the full text.',
    { query: z.string().max(200).optional(), limit: z.number().int().min(1).max(50).optional() }],
  ['get_note', planner.getNote, READ,
    'Read the full text of one note.',
    { note_id: id }],
  ['update_note', planner.updateNote, EDIT,
    'Edit an existing note. Use append to add to the end. Use body to replace the whole note: read it with get_note first and send back everything that should stay. Give one or the other.',
    { note_id: id, body: z.string().trim().min(1).max(50_000).optional(), append: z.string().trim().min(1).max(10_000).optional() }, { idempotentHint: false }],
  ['delete_task', planner.deleteTask, EDIT,
    'Permanently delete one task and any time blocks made from it. Only when the user asks to delete it; use set_task_completed for finished tasks.',
    { task_id: id }],
  ['delete_block', planner.deleteBlock, EDIT,
    'Permanently delete one calendar block. The task it came from, if any, is kept. Only when the user asks to delete or unschedule it.',
    { block_id: id }],
  ['delete_note', planner.deleteNote, EDIT,
    'Permanently delete one note. Only when the user asks to delete it.',
    { note_id: id }],
];

export function buildServer(getUser = userDoc) {
  const server = new McpServer({ name: 'planner', title: 'Planner', version: '1.0.0' }, {
    // The tools never change while running, and a client told they might would
    // hold a connection open to hear about it.
    capabilities: { tools: { listChanged: false } },
    instructions: `The user's personal daily planner: tasks, calendar blocks and notes. All dates and times are in ${TIME_ZONE}. Call get_schedule to learn today's date before working out words like "tomorrow". Deleting cannot be undone: delete only what the user asked to delete, and if more than one item could match, ask which one first.`,
  });
  for (const [name, run, hints, description, inputSchema, extraHints] of TOOLS) {
    const annotations = { ...hints, ...extraHints };
    server.registerTool(name, { description, inputSchema: z.object(inputSchema), annotations }, async (args) => {
      try {
        const result = await run(getUser(), args);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (err) {
        const known = err instanceof planner.PlannerError;
        if (!known) console.error(`MCP tool ${name} failed:`, err);
        return {
          isError: true,
          content: [{ type: 'text', text: known ? err.message : 'The planner could not complete that. Check the schedule before trying again.' }],
        };
      }
    });
  }
  return server;
}

const rpcError = (res, status, code, message) =>
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });

export function createHandler(getUser = userDoc) {
  const serve = toNodeHandler(createMcpHandler(() => buildServer(getUser), {
    onerror: (err) => console.error('MCP request rejected:', err.message),
  }));
  return async function handler(req, res) {
    const auth = req.headers.authorization || '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!secretMatches(given, process.env.MCP_SECRET)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return rpcError(res, 401, -32001, 'Unauthorized');
    }
    // GET opens a server-push stream and DELETE ends a session; a stateless
    // server has neither, and the spec's answer for that is 405.
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return rpcError(res, 405, -32000, 'Method not allowed');
    }

    let body;
    try {
      body = req.body; // Vercel parses on access, and throws on malformed JSON
    } catch {
      return rpcError(res, 400, -32700, 'Invalid JSON');
    }

    try {
      await serve(req, res, body);
    } catch (err) {
      console.error('MCP request failed:', err);
      if (!res.headersSent) rpcError(res, 500, -32603, 'Internal error');
    }
  };
}

export default createHandler();
