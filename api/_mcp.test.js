import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest'
import { createServer } from 'node:http'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createHandler } from './mcp.js'
import * as planner from './_planner.js'

// Just enough of the Firestore admin API for the planner. Like the real one it
// rejects undefined values and updates to missing docs.
function fakeUser(seed = {}) {
  const data = structuredClone(seed)
  const check = (v) => {
    for (const [k, x] of Object.entries(v)) if (x === undefined) throw new Error(`undefined field ${k}`)
  }
  const refOf = (coll, id) => {
    const docs = (data[coll] ??= {})
    return {
      id,
      get: async () => ({ exists: id in docs, data: () => docs[id] }),
      set: async (v, opts) => { check(v); docs[id] = opts?.merge ? { ...docs[id], ...v } : v },
      update: async (v) => {
        check(v)
        if (!(id in docs)) throw new Error('NOT_FOUND')
        docs[id] = { ...docs[id], ...v }
      },
      delete: async () => { delete docs[id] },
    }
  }
  const snap = (coll, keep = () => true) => ({
    docs: Object.entries(data[coll] ?? {}).filter(([, v]) => keep(v))
      .map(([id, v]) => ({ id, ref: refOf(coll, id), data: () => v })),
  })
  let turn = Promise.resolve()
  return {
    data,
    collection: (coll) => ({
      doc: (id) => refOf(coll, id),
      get: async () => snap(coll),
      where: (field, _op, value) => ({ get: async () => snap(coll, v => v[field] === value) }),
    }),
    firestore: {
      // One at a time, which is what Firestore's retries amount to.
      runTransaction: (fn) => {
        const run = turn.then(async () => {
          const writes = []
          const result = await fn({ get: r => r.get(), update: (r, v) => { writes.push([r, v]) } })
          for (const [r, v] of writes) await r.update(v)
          return result
        })
        turn = run.catch(() => {})
        return run
      },
      batch: () => {
        const ops = []
        return {
          update: (ref, v) => ops.push(() => ref.update(v)),
          set: (ref, v, o) => ops.push(() => ref.set(v, o)),
          delete: (ref) => ops.push(() => ref.delete()),
          commit: async () => { for (const op of ops) await op() },
        }
      },
    },
  }
}

const task = (id, extra = {}) => ({
  id, title: id, notes: '', completed: false, assignedDate: null,
  recurringTemplateId: null, priority: null, sortIndex: 0, ...extra,
})
const block = (id, extra = {}) => ({
  id, title: id, notes: '', completed: false, date: '2026-03-10', allDay: false,
  startTime: '09:00', endTime: '10:00', todoTaskId: null, ...extra,
})
// 11pm on the 10th in New York, already the 11th in UTC.
const NOW = new Date('2026-03-11T03:00:00Z')

describe('planner operations', () => {
  it('uses the planner time zone for today', async () => {
    expect((await planner.getSchedule(fakeUser(), {}, NOW)).today).toBe('2026-03-10')
  })

  it('shows a day in order, without listing a scheduled task twice', async () => {
    const user = fakeUser({
      tasks: { a: task('a', { assignedDate: '2026-03-10' }), b: task('b', { assignedDate: '2026-03-10' }) },
      scheduledBlocks: {
        late: block('late', { startTime: '15:00', endTime: '16:00' }),
        early: block('early', { todoTaskId: 'a' }),
        day: block('day', { allDay: true, startTime: null, endTime: null }),
      },
    })
    const [day] = (await planner.getSchedule(user, {}, NOW)).days
    expect(day.weekday).toBe('Tuesday')
    expect(day.blocks.map(b => b.id)).toEqual(['day', 'early', 'late'])
    expect(day.tasks.map(t => t.id)).toEqual(['b'])
  })

  it('shows unfinished past items under today, as the app will, without writing', async () => {
    const seed = {
      tasks: {
        old: task('old', { assignedDate: '2026-03-07' }),
        done: task('done', { assignedDate: '2026-03-07', completed: true }),
        missedDaily: task('missedDaily', { assignedDate: '2026-03-07', recurringTemplateId: 'daily' }),
        weekly: task('weekly', { assignedDate: '2026-03-07', recurringTemplateId: 'weekly' }),
      },
      scheduledBlocks: { y: block('y', { date: '2026-03-09' }), ancient: block('ancient', { date: '2026-01-01' }) },
      recurringTemplates: {
        daily: { id: 'daily', title: 'Daily', recurrenceType: 'daily' },
        weekly: { id: 'weekly', title: 'Weekly', recurrenceType: 'weekly', dayOfWeek: 6 },
      },
    }
    const user = fakeUser(seed)
    const [day] = (await planner.getSchedule(user, {}, NOW)).days
    expect(day.tasks.map(t => t.id).sort()).toEqual(['old', 'weekly'])
    expect(day.blocks.map(b => b.id)).toEqual(['y'])
    expect(day.recurring_not_created_yet).toEqual(['Daily'])
    expect(user.data.tasks).toEqual(seed.tasks)
    expect(user.data.scheduledBlocks).toEqual(seed.scheduledBlocks)
  })

  it('filters tasks', async () => {
    const user = fakeUser({ tasks: {
      a: task('a', { title: 'Buy milk' }),
      b: task('b', { assignedDate: '2026-03-10' }),
      c: task('c', { assignedDate: '2026-03-01' }),
      d: task('d', { completed: true }),
    } })
    const ids = async (args) => (await planner.listTasks(user, args, NOW)).tasks.map(t => t.id)
    expect(await ids({})).toEqual(['a', 'b', 'c'])
    expect(await ids({ when: 'today' })).toEqual(['b'])
    expect(await ids({ when: 'overdue' })).toEqual(['c'])
    expect(await ids({ query: 'MILK' })).toEqual(['a'])
    expect(await ids({ status: 'completed' })).toEqual(['d'])
    expect((await planner.listTasks(user, { limit: 1 }, NOW)).total).toBe(3)
  })

  it('adds a task in the shape the app saves', async () => {
    const user = fakeUser({ tasks: { a: task('a', { sortIndex: 7 }) } })
    const { id } = await planner.addTask(user, { title: 'call the dentist', high_priority: true })
    expect(user.data.tasks[id]).toEqual({
      id, title: 'Call the Dentist', notes: '', completed: false, assignedDate: null,
      recurringTemplateId: null, priority: 'high', sortIndex: 8,
      createdAt: expect.any(String), updatedAt: expect.any(String),
    })
  })

  it('updates only the given task fields, and null clears the date', async () => {
    const user = fakeUser({ tasks: { a: task('a', { title: 'Keep', assignedDate: '2026-03-10', priority: 'high' }) } })
    await planner.updateTask(user, { task_id: 'a', date: null })
    expect(user.data.tasks.a).toMatchObject({ title: 'Keep', assignedDate: null, priority: 'high' })
    await expect(planner.updateTask(user, { task_id: 'a' })).rejects.toThrow(planner.PlannerError)
    await expect(planner.updateTask(user, { task_id: 'zz', title: 'x' })).rejects.toThrow(planner.PlannerError)
  })

  it('completing a task completes its blocks, and repeating it is harmless', async () => {
    const user = fakeUser({
      tasks: { a: task('a') },
      scheduledBlocks: { x: block('x', { todoTaskId: 'a' }), other: block('other') },
    })
    await planner.setTaskCompleted(user, { task_id: 'a', completed: true })
    await planner.setTaskCompleted(user, { task_id: 'a', completed: true })
    expect(user.data.tasks.a.completed).toBe(true)
    expect(user.data.scheduledBlocks.x.completed).toBe(true)
    expect(user.data.scheduledBlocks.other.completed).toBe(false)
    expect(user.data.settings.data.lastCompletedTask.id).toBe('a')
  })

  it('completing a block completes its task, even if the task is gone', async () => {
    const user = fakeUser({
      tasks: { a: task('a') },
      scheduledBlocks: { x: block('x', { todoTaskId: 'a' }), orphan: block('orphan', { todoTaskId: 'gone' }) },
    })
    await planner.setBlockCompleted(user, { block_id: 'x', completed: true })
    expect(user.data.tasks.a.completed).toBe(true)
    await planner.setBlockCompleted(user, { block_id: 'orphan', completed: true })
    expect(user.data.scheduledBlocks.orphan.completed).toBe(true)
  })

  it('schedules a task, defaulting to 30 minutes, once per day', async () => {
    const user = fakeUser({ tasks: { a: task('a', { title: 'Dentist', notes: 'n' }) } })
    const args = { task_id: 'a', date: '2026-03-11', start: '14:00' }
    const made = await planner.addBlock(user, args)
    expect(user.data.scheduledBlocks[made.id]).toMatchObject({
      title: 'Dentist', notes: 'n', startTime: '14:00', endTime: '14:30', allDay: false, todoTaskId: 'a',
    })
    await expect(planner.addBlock(user, args)).rejects.toThrow(/already on/)
  })

  it('rejects blocks that make no sense', async () => {
    const user = fakeUser()
    const date = '2026-03-11'
    for (const bad of [
      { title: 'x', date },
      { date, start: '09:00' },
      { title: 'x', date, start: '10:00', end: '09:00' },
      { title: 'x', date, start: '23:59' },
      { title: 'x', date, all_day: true, start: '09:00' },
    ]) await expect(planner.addBlock(user, bad)).rejects.toThrow(planner.PlannerError)
    expect(user.data.scheduledBlocks ?? {}).toEqual({})
  })

  it('moves a block keeping its length, and switches to and from all day', async () => {
    const user = fakeUser({ scheduledBlocks: { x: block('x') } })
    const stored = () => user.data.scheduledBlocks.x
    await planner.updateBlock(user, { block_id: 'x', start: '13:00' })
    expect(stored()).toMatchObject({ startTime: '13:00', endTime: '14:00' })
    await planner.updateBlock(user, { block_id: 'x', all_day: true })
    expect(stored()).toMatchObject({ allDay: true, startTime: null, endTime: null })
    await expect(planner.updateBlock(user, { block_id: 'x', all_day: false })).rejects.toThrow(planner.PlannerError)
    await planner.updateBlock(user, { block_id: 'x', start: '08:00' })
    expect(stored()).toMatchObject({ allDay: false, startTime: '08:00', endTime: '08:30' })
  })

  it('deletes only the item asked for, and returns what was removed', async () => {
    const user = fakeUser({
      tasks: { a: task('a'), b: task('b') },
      scheduledBlocks: { x: block('x', { todoTaskId: 'a' }), y: block('y', { todoTaskId: 'b' }), z: block('z') },
      notes: { n: { id: 'n', body: 'keep me safe' }, m: { id: 'm', body: 'other' } },
    })
    const gone = await planner.deleteTask(user, { task_id: 'a' })
    expect(gone.deleted_task.title).toBe('a')
    expect(gone.deleted_blocks.map(b => b.id)).toEqual(['x'])
    expect(Object.keys(user.data.tasks)).toEqual(['b'])
    expect(Object.keys(user.data.scheduledBlocks)).toEqual(['y', 'z'])
    await planner.deleteBlock(user, { block_id: 'y' })
    expect(Object.keys(user.data.scheduledBlocks)).toEqual(['z'])
    expect(Object.keys(user.data.tasks)).toEqual(['b'])
    expect((await planner.deleteNote(user, { note_id: 'n' })).deleted_note.body).toBe('keep me safe')
    expect(Object.keys(user.data.notes)).toEqual(['m'])
    await expect(planner.deleteTask(user, { task_id: 'a' })).rejects.toThrow(planner.PlannerError)
  })

  it('edits a note by adding to it or replacing it', async () => {
    const long = 'x'.repeat(3000)
    const user = fakeUser({ notes: {
      n: { id: 'n', body: 'Groceries\nmilk', projectId: 'p', createdAt: '2026-01-01' },
      long: { id: 'long', body: long },
    } })
    await planner.updateNote(user, { note_id: 'n', append: 'eggs' })
    expect(user.data.notes.n).toMatchObject({ body: 'Groceries\nmilk\neggs', projectId: 'p', createdAt: '2026-01-01' })
    const res = await planner.updateNote(user, { note_id: 'n', body: 'weekly shop\nbread' })
    expect(res.previous_body).toBe('Groceries\nmilk\neggs')
    expect(user.data.notes.n.body).toBe('Weekly Shop\nbread')
    expect((await planner.getNote(user, { note_id: 'long' })).body).toBe(long)
    for (const bad of [{ note_id: 'n' }, { note_id: 'n', body: 'a', append: 'b' }, { note_id: 'zz', append: 'b' }]) {
      await expect(planner.updateNote(user, bad)).rejects.toThrow(planner.PlannerError)
    }
  })

  it('keeps both of two additions made at once', async () => {
    const user = fakeUser({ notes: { n: { id: 'n', body: 'List' } } })
    await Promise.all(['eggs', 'milk'].map(append => planner.updateNote(user, { note_id: 'n', append })))
    expect(user.data.notes.n.body).toBe('List\neggs\nmilk')
  })

  it('treats yesterday\'s unfinished blocks as today\'s, matching get_schedule', async () => {
    const seed = {
      tasks: { a: task('a', { assignedDate: '2026-03-09' }) },
      scheduledBlocks: { y: block('y', { date: '2026-03-09', todoTaskId: 'a' }) },
    }
    const moved = fakeUser(seed)
    await planner.updateBlock(moved, { block_id: 'y', start: '15:00' }, NOW)
    expect(moved.data.scheduledBlocks.y).toMatchObject({ date: '2026-03-10', startTime: '15:00' })
    expect(moved.data.tasks.a.assignedDate).toBe('2026-03-10')
    const again = fakeUser(seed)
    await expect(planner.addBlock(again, { task_id: 'a', date: '2026-03-10', start: '15:00' }, NOW)).rejects.toThrow(/already on/)
    await planner.setBlockCompleted(again, { block_id: 'y', completed: true }, NOW)
    expect(again.data.scheduledBlocks.y).toMatchObject({ date: '2026-03-10', completed: true })
    const ticked = fakeUser(seed)
    await planner.setTaskCompleted(ticked, { task_id: 'a', completed: true }, NOW)
    expect(ticked.data.tasks.a).toMatchObject({ assignedDate: '2026-03-10', completed: true })
    expect(ticked.data.scheduledBlocks.y.date).toBe('2026-03-10')
  })

  it('keeps an overdue task and its block together', async () => {
    // Both left on the 9th and unticked: finishing the block finishes both today.
    const done = fakeUser({
      tasks: { a: task('a', { assignedDate: '2026-03-09' }) },
      scheduledBlocks: { y: block('y', { date: '2026-03-09', todoTaskId: 'a' }) },
    })
    await planner.setBlockCompleted(done, { block_id: 'y', completed: true }, NOW)
    expect(done.data.tasks.a).toMatchObject({ assignedDate: '2026-03-10', completed: true })
    // Shown as today's, given a time today, then moved: the task goes along.
    const late = fakeUser({
      tasks: { a: task('a', { assignedDate: '2026-03-09' }) },
      scheduledBlocks: { b: block('b', { todoTaskId: 'a' }) },
    })
    await planner.updateBlock(late, { block_id: 'b', date: '2026-03-11' }, NOW)
    expect(late.data.tasks.a.assignedDate).toBe('2026-03-11')
  })

  it('moves a recurring item with its block, unless that day has its own', async () => {
    const seed = {
      recurringTemplates: { g: { id: 'g', title: 'Gym', recurrenceType: 'daily' } },
      tasks: { i: task('i', { assignedDate: '2026-03-10', recurringTemplateId: 'g' }) },
      scheduledBlocks: { b: block('b', { todoTaskId: 'i' }) },
    }
    const free = fakeUser(seed)
    await planner.updateBlock(free, { block_id: 'b', date: '2026-03-12' }, NOW)
    expect(free.data.tasks.i.assignedDate).toBe('2026-03-12')
    const taken = fakeUser({ ...seed, tasks: { ...seed.tasks, j: task('j', { assignedDate: '2026-03-12', recurringTemplateId: 'g' }) } })
    await planner.updateBlock(taken, { block_id: 'b', date: '2026-03-12' }, NOW)
    expect(taken.data.tasks.i.assignedDate).toBe('2026-03-10')
  })

  it('shows an overdue weekly item once when today has one too', async () => {
    const user = fakeUser({
      recurringTemplates: { w: { id: 'w', title: 'Water', recurrenceType: 'weekly', dayOfWeek: 2 } },
      tasks: {
        old: task('old', { assignedDate: '2026-03-03', recurringTemplateId: 'w' }),
        now: task('now', { assignedDate: '2026-03-10', recurringTemplateId: 'w' }),
      },
    })
    expect((await planner.getSchedule(user, {}, NOW)).days[0].tasks).toHaveLength(1)
  })

  it('does not promise a recurring item that was deleted, or hide one with no date', async () => {
    const user = fakeUser({
      recurringTemplates: { g: { id: 'g', title: 'Gym', recurrenceType: 'daily' } },
      tasks: { i: task('i', { assignedDate: '2026-03-10', recurringTemplateId: 'g' }) },
      settings: { data: { generatedDates: ['2026-03-10'], lastBlockCarryDate: '2026-03-10' } },
    })
    await planner.updateTask(user, { task_id: 'i', date: null })
    expect(user.data.tasks.i).toMatchObject({ assignedDate: null, recurringTemplateId: null })
    await planner.deleteTask(user, { task_id: 'i' })
    expect((await planner.getSchedule(user, {}, NOW)).days[0].recurring_not_created_yet).toBeUndefined()
  })

  it('adds and finds notes', async () => {
    const user = fakeUser({ projects: { p: { id: 'p', name: 'Home' } }, notes: {
      old: { id: 'old', body: 'paint colours', projectId: 'p', createdAt: '2026-01-01' },
    } })
    const { id } = await planner.addNote(user, { body: 'gift ideas\nsocks' })
    expect(user.data.notes[id]).toMatchObject({ body: 'Gift Ideas\nsocks', unread: true, projectId: null })
    expect((await planner.searchNotes(user, {})).notes.map(n => n.id)).toEqual([id, 'old'])
    expect((await planner.searchNotes(user, { query: 'PAINT' })).notes[0].folder).toBe('Home')
  })
})

// 'auto' opens with the 2026-07-28 protocol, as Claude does; 'legacy' is the older one.
describe.each(['auto', 'legacy'])('MCP endpoint, through a real client (%s)', (mode) => {
  const SECRET = 'test-secret'
  let http, url, user

  beforeAll(async () => {
    vi.stubEnv('MCP_SECRET', SECRET)
    const handler = createHandler(() => user)
    http = createServer(async (req, res) => {
      // The helpers Vercel adds, including a body getter that throws lazily.
      const chunks = []
      for await (const c of req) chunks.push(c)
      const raw = Buffer.concat(chunks).toString()
      Object.defineProperty(req, 'body', { get: () => (raw ? JSON.parse(raw) : undefined) })
      res.status = (code) => { res.statusCode = code; return res }
      res.json = (v) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(v)) }
      handler(req, res)
    })
    await new Promise(r => http.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${http.address().port}/api/mcp`
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    http.closeAllConnections()
    await new Promise(r => http.close(r))
  })
  beforeEach(() => { user = fakeUser({ tasks: { a: task('a') } }) })

  const withClient = async (fn) => {
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${SECRET}` } },
    }))
    try { return await fn(client) } finally { await client.close() }
  }

  it('refuses a missing or wrong secret, and everyone when none is configured', async () => {
    const post = (headers) => fetch(url, { method: 'POST', headers, body: '{}' })
    expect((await post({})).status).toBe(401)
    expect((await post({ Authorization: 'Bearer nope' })).status).toBe(401)
    vi.stubEnv('MCP_SECRET', '')
    expect((await post({ Authorization: 'Bearer ' })).status).toBe(401)
    vi.stubEnv('MCP_SECRET', SECRET)
  })

  it('answers GET with 405 and broken JSON with 400', async () => {
    const headers = { Authorization: `Bearer ${SECRET}` }
    expect((await fetch(url, { headers })).status).toBe(405)
    expect((await fetch(url, { method: 'POST', headers, body: '{oops' })).status).toBe(400)
  })

  it('offers the tools, with every delete marked destructive', async () => {
    const { tools } = await withClient(c => {
      // Served as asked, not turned away and left to fall back.
      expect(c.getProtocolEra()).toBe(mode === 'auto' ? 'modern' : 'legacy')
      return c.listTools()
    })
    expect(tools).toHaveLength(15)
    const deletes = tools.filter(t => t.name.startsWith('delete_'))
    expect(deletes).toHaveLength(3)
    expect(deletes.every(t => t.annotations.destructiveHint && !t.annotations.readOnlyHint)).toBe(true)
  })

  it('adds a task and schedules it', async () => {
    await withClient(async (c) => {
      const call = async (name, args) => JSON.parse((await c.callTool({ name, arguments: args })).content[0].text)
      const made = await call('add_task', { title: 'call the dentist', date: '2026-03-11' })
      await call('add_block', { task_id: made.id, date: '2026-03-11', start: '14:00' })
      const { days: [day] } = await call('get_schedule', { start_date: '2026-03-11' })
      expect(day.blocks).toMatchObject([{ title: 'Call the Dentist', start: '14:00', end: '14:30', task_id: made.id }])
      expect(day.tasks).toEqual([])
    })
  })

  it('reports bad input as an error and hides internal failures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await withClient(async (c) => {
      const call = (name, args) => c.callTool({ name, arguments: args })
      expect((await call('add_task', { title: 'x', date: '2026-02-30' })).isError).toBe(true)
      expect((await call('add_block', { title: 'x', date: '2026-02-20', start: '9am' })).isError).toBe(true)
      expect((await call('update_task', { task_id: '../x', title: 'x' })).isError).toBe(true)
      expect((await call('set_task_completed', { task_id: 'zz', completed: true })).content[0].text).toMatch(/No task/)
      user = { collection: () => { throw new Error('secret detail') } }
      const failed = await call('list_tasks', {})
      expect(failed.isError).toBe(true)
      expect(failed.content[0].text).not.toMatch(/secret detail/)
    })
    vi.restoreAllMocks()
  })
})
