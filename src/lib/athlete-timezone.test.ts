import { expect, it } from 'vitest'
import {
  browserTimezoneFromCookie,
  planConstraintDefaults,
  resolveAthleteTimezone,
} from './plan-constraints'
import { calendarToday, rescheduleWorkoutSchema } from './training-calendar'
import { openExportSchema } from './plan-export'

it('uses an explicit profile zone, then the browser, then UTC', () => {
  expect(resolveAthleteTimezone('UTC', 'Asia/Tokyo')).toBe('UTC')
  expect(resolveAthleteTimezone('America/New_York', 'Asia/Tokyo')).toBe('America/New_York')
  expect(resolveAthleteTimezone(null, 'Asia/Tokyo')).toBe('Asia/Tokyo')
  expect(resolveAthleteTimezone('invalid', 'invalid')).toBe('UTC')
  expect(planConstraintDefaults(null, 'Asia/Tokyo').timezone).toBe('Asia/Tokyo')
})

it('accepts valid encoded cookie zones and safely ignores malformed untrusted cookies', () => {
  expect(browserTimezoneFromCookie('Asia%2FTokyo')).toBe('Asia/Tokyo')
  expect(browserTimezoneFromCookie('UTC')).toBe('UTC')
  for (const value of [undefined, '%', 'bad-zone', 'Asia%252FTokyo'])
    expect(browserTimezoneFromCookie(value)).toBeUndefined()
})

it('keeps Today local across UTC midnight, DST and the year boundary', () => {
  expect(
    calendarToday(resolveAthleteTimezone(null, 'Asia/Tokyo'), new Date('2026-12-31T15:00:00Z')),
  ).toBe('2027-01-01')
  expect(calendarToday('America/New_York', new Date('2026-03-08T04:59:00Z'))).toBe('2026-03-07')
  expect(calendarToday('America/New_York', new Date('2026-03-08T07:01:00Z'))).toBe('2026-03-08')
})

it('validates browser hints without admitting client-selected owners', () => {
  const input = { goalId: '00000000-0000-4000-8000-000000000001', browserTimezone: 'Asia/Tokyo' }
  expect(openExportSchema.safeParse(input).success).toBe(true)
  expect(openExportSchema.safeParse({ ...input, browserTimezone: 'bad-zone' }).success).toBe(false)
  expect(openExportSchema.safeParse({ ...input, userId: 'other' }).success).toBe(false)
  expect(rescheduleWorkoutSchema.shape.browserTimezone.safeParse('bad-zone').success).toBe(false)
})
