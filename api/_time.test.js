import { describe, it, expect } from 'vitest'
import { dateInZone } from './_time.js'

describe('dateInZone', () => {
  it('resolves the local day, not the UTC one', () => {
    // 03:00 EDT on 6 Sep: the same day in both.
    expect(dateInZone(new Date('2026-09-06T07:00:00Z'))).toBe('2026-09-06')
    // 23:30 EDT on 5 Sep is already the 6th in UTC; locally it is still the 5th.
    expect(dateInZone(new Date('2026-09-06T03:30:00Z'))).toBe('2026-09-05')
  })
})
