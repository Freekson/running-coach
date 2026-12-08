import { afterEach, expect, it, vi } from 'vitest'
import { formatLocalDate } from './local-date-format'

afterEach(() => vi.unstubAllEnvs())

it.each(['Pacific/Honolulu', 'Asia/Tokyo', 'Europe/Warsaw', 'America/New_York', 'UTC'])(
  'formats a date-only value in the requested locale without shifting its day in %s',
  (timezone) => {
    vi.stubEnv('TZ', timezone)
    expect(formatLocalDate('2026-12-05', 'en-GB')).toBe('5 Dec 2026')
    expect(formatLocalDate('2026-12-05', 'en-US')).toBe('Dec 5, 2026')
    expect(formatLocalDate('2026-12-05', 'uk-UA')).toContain('5 груд.')
    expect(formatLocalDate('2026-03-08', 'en-GB')).toBe('8 Mar 2026')
    expect(formatLocalDate('2026-11-01', 'en-GB')).toBe('1 Nov 2026')
  },
)
