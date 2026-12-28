import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ send: null, blocks: [], settings: {}, reads: 0 }))
vi.mock('web-push', () => ({ default: { setVapidDetails: () => {}, sendNotification: (...a) => h.send(...a) } }))
vi.mock('./_firebase.js', () => ({
  secretMatches: () => true,
  userDoc: () => ({
    collection: (name) => ({
      where: (field, op, value) => ({ get: async () => {
        expect([name, op]).toEqual(['scheduledBlocks', '>='])
        const docs = h.blocks.filter(b => b[field] >= value).map(b => ({ data: () => b }))
        h.reads += docs.length
        return { docs }
      } }),
      get: async () => {
        expect(name).toBe('pushSubscriptions')
        const docs = [{ data: () => ({ endpoint: 'x' }), ref: { delete: async () => {} } }]
        return { docs, size: 1, empty: false }
      },
      doc: () => ({ get: async () => ({ exists: true, data: () => h.settings }) }),
    }),
  }),
}))
const { default: handler } = await import('./push-due.js')

const run = async () => {
  const out = {}
  const res = { status: c => { out.code = c; return res }, json: b => { out.body = b; return res } }
  await handler({ headers: {}, query: {} }, res)
  return out
}
const block = (id, date, extra) => ({ id, date, title: id, startTime: '09:00', endTime: '10:00', completed: false, ...extra })

describe('push-due', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-10T13:15:00Z') }) // 9:15 in New York
    for (const k of ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT']) vi.stubEnv(k, 'x')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.assign(h, { send: async () => {}, reads: 0, settings: { lastBlockCarryDate: '2026-03-09' } })
    h.blocks = [
      ...Array.from({ length: 500 }, (_, i) => block(`old${i}`, '2025-06-01', { completed: true })),
      block('Late', '2026-03-05'), block('Now', '2026-03-10'),
    ]
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it('reads only recent blocks, and still finds ones left from earlier days', async () => {
    const { code, body } = await run()
    expect(code).toBe(200)
    expect(body).toMatchObject({ sent: 1, due: 2 })
    expect(h.reads).toBe(2)
  })

  it('includes today when another time zone has already stamped tomorrow', async () => {
    h.settings = { lastBlockCarryDate: '2026-03-20' }
    expect((await run()).body.due).toBe(1)
  })

  it('reports failure when nothing could be delivered', async () => {
    h.send = async () => { throw Object.assign(new Error('no'), { statusCode: 403 }) }
    expect(await run()).toMatchObject({ code: 502, body: { ok: false, sent: 0, failed: 1 } })
  })

  it('does not count an expired subscription as a failure', async () => {
    h.send = async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }) }
    expect((await run()).code).toBe(200)
  })
})
