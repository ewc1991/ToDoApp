import { describe, it, expect } from 'vitest'
import {
  buildDigest, dateInZone, blockTimeLabel, subjectFor, renderHtml, renderText,
} from './_digest.js'

const DAY = '2026-09-06'

const base = {
  dateStr: DAY,
  now: new Date('2026-09-06T07:00:00.000Z'),
  lastSentAt: '2026-09-05T07:00:00.000Z',
}

describe('dateInZone', () => {
  // The cron fires at 07:00 UTC, when New York is still on the previous day's
  // evening in winter and the small hours in summer. Either way the digest must
  // be for the day the reader is waking into.
  it('resolves the local day, not the UTC one', () => {
    // 03:00 EDT on 6 Sep — UTC has already rolled over to the 6th too.
    expect(dateInZone(new Date('2026-09-06T07:00:00Z'))).toBe('2026-09-06')
    // 23:30 EDT on 5 Sep is already the 6th in UTC; locally it is still the 5th.
    expect(dateInZone(new Date('2026-09-06T03:30:00Z'))).toBe('2026-09-05')
  })
})

describe('schedule', () => {
  it('lists only blocks for the day, in time order, skipping completed ones', () => {
    const d = buildDigest({
      ...base,
      blocks: [
        { id: 'b', date: DAY, startTime: '14:00', endTime: '15:00', title: 'Afternoon' },
        { id: 'a', date: DAY, startTime: '09:00', endTime: '09:30', title: 'Standup' },
        { id: 'c', date: DAY, startTime: '11:00', endTime: '12:00', title: 'Done', completed: true },
        { id: 'd', date: '2026-09-07', startTime: '10:00', endTime: '11:00', title: 'Tomorrow' },
      ],
    })
    expect(d.schedule.map(b => b.title)).toEqual(['Standup', 'Afternoon'])
  })

  it('labels a block that runs to end of day', () => {
    expect(blockTimeLabel({ startTime: '22:00', endTime: '00:00' })).toBe('10:00 PM – midnight')
    expect(blockTimeLabel({ startTime: '09:00', endTime: '10:30' })).toBe('9:00 AM – 10:30 AM')
  })
})

describe('unscheduled today', () => {
  it('excludes tasks already promoted to a time block', () => {
    const d = buildDigest({
      ...base,
      tasks: [
        { id: 't1', title: 'Loose', assignedDate: DAY },
        { id: 't2', title: 'Already scheduled', assignedDate: DAY },
      ],
      blocks: [{ id: 'b', date: DAY, startTime: '09:00', endTime: '10:00', title: 'Block', todoTaskId: 't2' }],
    })
    expect(d.dueToday.map(t => t.title)).toEqual(['Loose'])
  })

  it('includes recurring occurrences the app has not created yet', () => {
    // Nobody has opened the app today, so no instance row exists.
    const d = buildDigest({
      ...base,
      templates: [{ id: 'r1', title: 'Vitamins', recurrenceType: 'daily' }],
    })
    expect(d.dueToday.map(t => t.title)).toEqual(['Vitamins'])
    expect(d.dueToday[0].recurring).toBe(true)
  })

  it('does not double up when the instance already exists', () => {
    const d = buildDigest({
      ...base,
      tasks: [{ id: 't1', title: 'Vitamins', assignedDate: DAY, recurringTemplateId: 'r1' }],
      templates: [{ id: 'r1', title: 'Vitamins', recurrenceType: 'daily' }],
    })
    expect(d.dueToday.map(t => t.title)).toEqual(['Vitamins'])
  })

  it('leaves out completed and other days', () => {
    const d = buildDigest({
      ...base,
      tasks: [
        { id: 'a', title: 'Done', assignedDate: DAY, completed: true },
        { id: 'b', title: 'Tomorrow', assignedDate: '2026-09-07' },
      ],
    })
    expect(d.dueToday).toEqual([])
  })
})

describe('backlog', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({
    id: `b${i}`, title: `Backlog ${i}`, createdAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
  }))

  it('caps the list and reports the remainder', () => {
    const d = buildDigest({ ...base, tasks: many })
    expect(d.backlog).toHaveLength(15)
    expect(d.backlogHidden).toBe(5)
  })

  it('excludes dated, completed and recurring tasks', () => {
    const d = buildDigest({
      ...base,
      tasks: [
        { id: 'a', title: 'Undated' },
        { id: 'b', title: 'Dated', assignedDate: DAY },
        { id: 'c', title: 'Done', completed: true },
        { id: 'd', title: 'Recurring instance', recurringTemplateId: 'r1' },
      ],
    })
    expect(d.backlog.map(t => t.title)).toEqual(['Undated'])
  })
})

describe('high priority', () => {
  const flagged = {
    ...base,
    tasks: [
      { id: 't1', title: 'Ordinary today', assignedDate: DAY, sortIndex: 0 },
      { id: 't2', title: 'Urgent today', assignedDate: DAY, sortIndex: 5, priority: 'high' },
      { id: 'b1', title: 'Ordinary backlog', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'b2', title: 'Urgent backlog', createdAt: '2026-01-02T00:00:00Z', priority: 'high' },
    ],
  }

  it('collects flagged tasks from both lists, today first', () => {
    const d = buildDigest(flagged)
    expect(d.highPriority.map(t => t.title)).toEqual(['Urgent today', 'Urgent backlog'])
  })

  it('lifts them out of their own sections rather than repeating them', () => {
    const d = buildDigest(flagged)
    expect(d.dueToday.map(t => t.title)).toEqual(['Ordinary today'])
    expect(d.backlog.map(t => t.title)).toEqual(['Ordinary backlog'])
    expect(d.counts.dueToday).toBe(1)
    expect(d.counts.backlog).toBe(1)
  })

  it('never lets a flagged task fall off the end of a capped backlog', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `b${i}`, title: `Backlog ${i}`, createdAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
    }))
    // Oldest-first ordering would otherwise push this one well past the cap.
    many[19].priority = 'high'
    const d = buildDigest({ ...base, tasks: many })
    expect(d.highPriority.map(t => t.title)).toEqual(['Backlog 19'])
    expect(d.backlog).toHaveLength(15)
    expect(d.backlogHidden).toBe(4)
  })

  it('ignores completed and already-scheduled tasks like every other section', () => {
    const d = buildDigest({
      ...base,
      tasks: [
        { id: 'c', title: 'Done', assignedDate: DAY, completed: true, priority: 'high' },
        { id: 'p', title: 'Promoted', assignedDate: DAY, priority: 'high' },
      ],
      blocks: [{ id: 'b', date: DAY, startTime: '09:00', endTime: '10:00', title: 'Block', todoTaskId: 'p' }],
    })
    expect(d.highPriority).toEqual([])
  })

  it('leads the subject line with the flagged count', () => {
    expect(subjectFor(buildDigest(flagged)))
      .toBe('Sunday, September 6 — 2 high priority · 1 to do')
  })

  it('renders the flagged block above the schedule in both formats', () => {
    const d = buildDigest({
      ...flagged,
      blocks: [{ id: 'b', date: DAY, startTime: '09:00', endTime: '09:30', title: 'Standup' }],
    })
    const html = renderHtml(d)
    expect(html.indexOf('Urgent today')).toBeGreaterThan(-1)
    expect(html.indexOf('Urgent today')).toBeLessThan(html.indexOf('Standup'))
    expect(html).toContain('High priority (2)')

    const text = renderText(d)
    expect(text.indexOf('Urgent today')).toBeLessThan(text.indexOf('Standup'))
    expect(text).toContain('HIGH PRIORITY')
  })

  it('carries the flag onto a block promoted from a flagged task', () => {
    // A note scheduled at a time becomes a task plus the block that occupies
    // the slot. The task is represented by the block, so the block is where
    // the flag has to show or it disappears from the email entirely.
    const d = buildDigest({
      ...base,
      tasks: [{ id: 't', title: 'See the dentist', assignedDate: DAY, priority: 'high' }],
      blocks: [{ id: 'b', date: DAY, startTime: '09:00', endTime: '10:00', title: 'See the dentist', todoTaskId: 't' }],
    })
    // Represented once, as the block — not repeated in the flagged list.
    expect(d.highPriority).toEqual([])
    expect(d.schedule[0].priority).toBe('high')
    expect(renderHtml(d)).toContain('⚑ High')
    expect(renderText(d)).toContain('See the dentist  (high priority)')
  })

  it('leaves an ordinary block unflagged', () => {
    const d = buildDigest({
      ...base,
      tasks: [{ id: 't', title: 'Plain', assignedDate: DAY }],
      blocks: [{ id: 'b', date: DAY, startTime: '09:00', endTime: '10:00', title: 'Plain', todoTaskId: 't' }],
    })
    expect(d.schedule[0].priority).toBeUndefined()
    expect(renderText(d)).not.toContain('(high priority)')
  })

  it('omits the block entirely when nothing is flagged', () => {
    const d = buildDigest({ ...base, tasks: [{ id: 't', title: 'Plain', assignedDate: DAY }] })
    expect(d.highPriority).toEqual([])
    expect(renderHtml(d)).not.toContain('High priority')
    expect(renderText(d)).not.toContain('HIGH PRIORITY')
  })
})

describe('all day', () => {
  const allDayBlock = (over = {}) => ({
    id: 'a1', date: DAY, title: 'Conference', allDay: true,
    startTime: null, endTime: null, createdAt: '2026-09-01T00:00:00Z', ...over,
  })

  it('lists all-day items separately from the timed schedule', () => {
    const d = buildDigest({
      ...base,
      blocks: [
        allDayBlock(),
        { id: 'b', date: DAY, startTime: '09:00', endTime: '09:30', title: 'Standup' },
      ],
    })
    expect(d.allDay.map(b => b.title)).toEqual(['Conference'])
    expect(d.schedule.map(b => b.title)).toEqual(['Standup'])
    expect(d.counts.allDay).toBe(1)
  })

  it('keeps a timeless block out of the sort that reads its clock', () => {
    // timeToMinutes(null) is NaN; leaving an all-day block in the schedule
    // makes the comparator return NaN and scrambles the running order.
    const d = buildDigest({
      ...base,
      blocks: [
        { id: 'b2', date: DAY, startTime: '14:00', endTime: '15:00', title: 'Afternoon' },
        allDayBlock(),
        { id: 'b1', date: DAY, startTime: '09:00', endTime: '09:30', title: 'Morning' },
      ],
    })
    expect(d.schedule.map(b => b.title)).toEqual(['Morning', 'Afternoon'])
  })

  it('orders all-day items oldest first, and skips completed ones', () => {
    const d = buildDigest({
      ...base,
      blocks: [
        allDayBlock({ id: 'a2', title: 'Second', createdAt: '2026-09-02T00:00:00Z' }),
        allDayBlock({ id: 'a1', title: 'First', createdAt: '2026-09-01T00:00:00Z' }),
        allDayBlock({ id: 'a3', title: 'Done', completed: true }),
      ],
    })
    expect(d.allDay.map(b => b.title)).toEqual(['First', 'Second'])
  })

  it('ignores all-day items on another date', () => {
    const d = buildDigest({ ...base, blocks: [allDayBlock({ date: '2026-09-07' })] })
    expect(d.allDay).toEqual([])
  })

  it('inherits the flag from the task it was promoted from', () => {
    const d = buildDigest({
      ...base,
      tasks: [{ id: 't', title: 'Move house', assignedDate: DAY, priority: 'high' }],
      blocks: [allDayBlock({ title: 'Move house', todoTaskId: 't' })],
    })
    expect(d.allDay[0].priority).toBe('high')
    expect(d.highPriority).toEqual([])
    expect(renderText(d)).toContain('Move house  (high priority)')
  })

  it('renders above the schedule, and vanishes when there is none', () => {
    const d = buildDigest({
      ...base,
      blocks: [allDayBlock(), { id: 'b', date: DAY, startTime: '09:00', endTime: '09:30', title: 'Standup' }],
    })
    const html = renderHtml(d)
    expect(html.indexOf('Conference')).toBeLessThan(html.indexOf('Standup'))
    expect(renderText(d).indexOf('ALL DAY')).toBeLessThan(renderText(d).indexOf('SCHEDULE'))

    const empty = buildDigest(base)
    expect(renderHtml(empty)).not.toContain('All day')
    expect(renderText(empty)).not.toContain('ALL DAY')
  })

  it('counts into the subject line', () => {
    const d = buildDigest({ ...base, blocks: [allDayBlock()] })
    expect(subjectFor(d)).toBe('Sunday, September 6 — 1 all day')
  })
})

describe('left from yesterday', () => {
  const PREV = '2026-09-05'

  it('lists yesterday’s incomplete blocks, all-day first, then by time', () => {
    const d = buildDigest({
      ...base,
      blocks: [
        { id: 'b2', date: PREV, startTime: '15:00', endTime: '16:00', title: 'Afternoon' },
        { id: 'b1', date: PREV, startTime: '09:00', endTime: '10:00', title: 'Morning' },
        { id: 'a', date: PREV, title: 'Errands', allDay: true, startTime: null, endTime: null },
        { id: 'c', date: PREV, startTime: '11:00', endTime: '12:00', title: 'Done', completed: true },
        { id: 'o', date: '2026-09-04', startTime: '09:00', endTime: '10:00', title: 'Two days ago' },
        { id: 't', date: DAY, startTime: '09:00', endTime: '10:00', title: 'Today' },
      ],
    })
    expect(d.yesterday.map(b => b.title)).toEqual(['Errands', 'Morning', 'Afternoon'])
    expect(d.schedule.map(b => b.title)).toEqual(['Today'])
    expect(d.counts.yesterday).toBe(3)
  })

  it('crosses a month boundary', () => {
    const d = buildDigest({
      ...base,
      dateStr: '2026-10-01',
      blocks: [{ id: 'b', date: '2026-09-30', startTime: '09:00', endTime: '10:00', title: 'End of month' }],
    })
    expect(d.yesterday.map(b => b.title)).toEqual(['End of month'])
  })

  it('renders in both formats and counts into the subject', () => {
    const d = buildDigest({
      ...base,
      tasks: [{ id: 't', title: 'Urgent', assignedDate: PREV, priority: 'high' }],
      blocks: [{ id: 'b', date: PREV, startTime: '09:00', endTime: '10:00', title: 'Urgent', todoTaskId: 't' }],
    })
    expect(renderHtml(d)).toContain('Left from yesterday (1)')
    expect(renderText(d)).toContain('9:00 AM – 10:00 AM  Urgent  (high priority)')
    expect(subjectFor(d)).toBe('Sunday, September 6 — 1 left from yesterday')
  })

  it('vanishes when everything was finished', () => {
    const d = buildDigest(base)
    expect(renderHtml(d)).not.toContain('Left from yesterday')
    expect(renderText(d)).not.toContain('LEFT FROM YESTERDAY')
  })
})

describe('notes', () => {
  const notes = [
    { id: 'n1', body: 'oldest', createdAt: '2026-09-01T10:00:00.000Z' },
    { id: 'n2', body: 'before the last digest', createdAt: '2026-09-05T06:00:00.000Z' },
    { id: 'n3', body: 'overnight from the ring', createdAt: '2026-09-06T04:00:00.000Z' },
  ]

  it('splits on the watermark, newest first', () => {
    const d = buildDigest({ ...base, notes })
    expect(d.newNotes.map(n => n.body)).toEqual(['overnight from the ring'])
    expect(d.archive.map(n => n.body)).toEqual(['before the last digest', 'oldest'])
  })

  it('falls back to the last 24 hours on the first ever run', () => {
    const d = buildDigest({ ...base, notes, lastSentAt: null })
    expect(d.newNotes.map(n => n.body)).toEqual(['overnight from the ring'])
  })

  it('caps the archive and reports the remainder', () => {
    const lots = Array.from({ length: 50 }, (_, i) => ({
      id: `x${i}`, body: `note ${i}`, createdAt: `2026-08-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
    }))
    const d = buildDigest({ ...base, notes: lots })
    expect(d.archive).toHaveLength(40)
    expect(d.archiveHidden).toBe(10)
  })
})

describe('rendering', () => {
  const full = () => buildDigest({
    ...base,
    blocks: [{ id: 'b', date: DAY, startTime: '09:00', endTime: '09:30', title: 'Standup' }],
    tasks: [{ id: 't', title: 'Call the dentist', assignedDate: DAY }],
    notes: [{ id: 'n', body: 'buy milk', createdAt: '2026-09-06T04:00:00.000Z' }],
  })

  it('summarises the day in the subject', () => {
    expect(subjectFor(full())).toBe('Sunday, September 6 — 1 scheduled · 1 to do · 1 new note')
  })

  it('says so plainly when there is nothing on', () => {
    expect(subjectFor(buildDigest(base))).toBe('Sunday, September 6 — nothing scheduled')
  })

  it('renders every section into the HTML', () => {
    const html = renderHtml(full())
    expect(html).toContain('Standup')
    expect(html).toContain('Call the dentist')
    expect(html).toContain('buy milk')
    expect(html).toContain('9:00 AM – 9:30 AM')
  })

  it('escapes note text rather than letting it become markup', () => {
    const d = buildDigest({
      ...base,
      notes: [{ id: 'n', body: '<script>alert(1)</script>', createdAt: '2026-09-06T04:00:00.000Z' }],
    })
    const html = renderHtml(d)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('produces a plain-text alternative covering the same ground', () => {
    const text = renderText(full())
    expect(text).toContain('Standup')
    expect(text).toContain('Call the dentist')
    expect(text).toContain('buy milk')
    expect(text).not.toContain('<div')
  })

  it('states the empty cases instead of showing blank sections', () => {
    const html = renderHtml(buildDigest(base))
    expect(html).toContain('Nothing on the calendar.')
    expect(html).toContain('Nothing due today.')
    expect(html).toContain('Nothing new since yesterday.')
  })
})

describe('inline style attributes', () => {
  // Style values are interpolated into double-quoted attributes. A double quote
  // inside one (a font name, say) closes the attribute early and silently drops
  // every declaration after it — the email still renders, just wrong.
  it('never emits a double quote inside a style attribute', () => {
    const html = renderHtml(buildDigest({
      ...base,
      blocks: [{ id: 'b', date: DAY, startTime: '09:00', endTime: '10:00', title: 'Block' }],
      tasks: [{ id: 't', title: 'Task', assignedDate: DAY }],
      notes: [{ id: 'n', body: 'Note', createdAt: '2026-09-06T04:00:00.000Z' }],
    }))
    for (const attr of html.matchAll(/style="([^"]*)"/g)) {
      expect(attr[1]).not.toContain('"')
    }
    // The declaration that broke: the font stack must survive intact.
    expect(html).toMatch(/font-family:[^"]*sans-serif/)
    expect(html).toContain('max-width:600px')
  })
})

describe('before the app has been opened for the day', () => {
  const task = (id, extra) => ({ id, title: id, completed: false, sortIndex: 0, ...extra })
  const block = (id, date, extra) => ({ id, title: id, date, startTime: '09:00', endTime: '10:00', completed: false, ...extra })
  it('includes overdue tasks, older leftovers, and tasks whose block is another day', () => {
    const d = buildDigest({
      dateStr: '2026-03-10', lastBlockCarryDate: '2026-03-07',
      tasks: [task('late', { assignedDate: '2026-03-08', priority: 'high' }), task('due', { assignedDate: '2026-03-10' }), task('timed', { assignedDate: '2026-03-08' })],
      blocks: [block('b1', '2026-03-13', { todoTaskId: 'due' }), block('b2', '2026-03-08', { todoTaskId: 'timed' }), block('ancient', '2026-03-01')],
    })
    expect(d.highPriority.map(t => t.id)).toEqual(['late'])
    expect(d.dueToday.map(t => t.id)).toEqual(['due'])
    expect(d.yesterday.map(b => b.id)).toEqual(['b2'])
    expect(renderText(d)).toContain('LEFT FROM EARLIER DAYS')
  })
  it('does not list a recurring item deleted from a day already opened', () => {
    const templates = [{ id: 'g', title: 'Gym', recurrenceType: 'daily' }]
    expect(buildDigest({ dateStr: '2026-03-10', templates, generatedDates: ['2026-03-10'] }).dueToday).toEqual([])
    expect(buildDigest({ dateStr: '2026-03-10', templates }).dueToday).toHaveLength(1)
  })
})
