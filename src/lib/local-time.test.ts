import { afterEach, expect, it } from 'vitest'
import {
  formatLocalDateTime,
  formatLocalDay,
  formatLocalTime,
  localNoonOffsetMinutes,
} from './local-time'

const originalTimezone = process.env.TZ

afterEach(() => {
  if (originalTimezone === undefined) delete process.env.TZ
  else process.env.TZ = originalTimezone
})

it.each([
  ['Asia/Tokyo', 'Jan 1, 2027, 08:30'],
  ['Europe/Warsaw', 'Jan 1, 2027, 00:30'],
  ['America/New_York', 'Dec 31, 2026, 18:30'],
  ['UTC', 'Dec 31, 2026, 23:30'],
])('formats an unchanged instant in %s instead of the OS zone', (zone, expected) => {
  process.env.TZ = 'Pacific/Honolulu'
  expect(formatLocalDateTime('2026-12-31T23:30:00Z', zone)).toBe(expected)
})

it('handles both sides of DST gaps and overlaps without inventing wall-clock instants', () => {
  const time = (instant: string, zone: string) => formatLocalTime(instant, zone)
  expect(time('2026-03-08T06:59:00Z', 'America/New_York')).toBe('01:59')
  expect(time('2026-03-08T07:00:00Z', 'America/New_York')).toBe('03:00')
  expect(time('2026-11-01T05:30:00Z', 'America/New_York')).toBe('01:30')
  expect(time('2026-11-01T06:30:00Z', 'America/New_York')).toBe('01:30')
  expect(time('2026-03-29T00:59:00Z', 'Europe/Warsaw')).toBe('01:59')
  expect(time('2026-03-29T01:00:00Z', 'Europe/Warsaw')).toBe('03:00')
  expect(time('2026-10-25T00:30:00Z', 'Europe/Warsaw')).toBe('02:30')
  expect(time('2026-10-25T01:30:00Z', 'Europe/Warsaw')).toBe('02:30')
})

it.each([
  ['Asia/Tokyo', '2027-01-01', -540],
  ['UTC', '2027-01-01', 0],
  ['Europe/Warsaw', '2026-03-29', -120],
  ['Europe/Warsaw', '2026-10-25', -60],
  ['America/New_York', '2026-03-08', 240],
  ['America/New_York', '2026-11-01', 300],
])('uses the offset at noon on %s %s for new weight readings', (zone, date, offset) => {
  expect(localNoonOffsetMinutes(date, zone)).toBe(offset)
})

it('uses the viewer timezone across a UTC calendar boundary', () => {
  process.env.TZ = 'Asia/Tokyo'
  expect(formatLocalDateTime('2026-11-09T23:30:00Z')).toBe('Nov 10, 2026, 08:30')
  expect(formatLocalTime('2026-11-09T23:30:00Z')).toBe('08:30')
  expect(formatLocalDay('2026-11-09T23:30:00Z')).toBe('Nov 10')

  process.env.TZ = 'America/Los_Angeles'
  expect(formatLocalDateTime('2026-11-09T23:30:00Z')).toBe('Nov 9, 2026, 15:30')
})

it('uses the browser timezone rules through daylight saving changes', () => {
  process.env.TZ = 'America/Los_Angeles'
  expect(formatLocalTime('2026-03-08T09:30:00Z')).toBe('01:30')
  expect(formatLocalTime('2026-03-08T10:30:00Z')).toBe('03:30')
  expect(formatLocalDateTime('malformed')).toBeNull()
})
