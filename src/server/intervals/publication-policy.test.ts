import { expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { publicationUnavailableReason } from './publication-policy'

it.each([
  { instant: '2026-12-07T15:01:00Z', timeZone: 'Asia/Tokyo', localDate: '2026-12-08' },
  { instant: '2026-03-08T07:30:00Z', timeZone: 'America/New_York', localDate: '2026-03-08' },
])(
  'allows a workout on the athlete-local date in $timeZone at $instant',
  ({ instant, timeZone, localDate }) => {
    expect(
      publicationUnavailableReason({
        localDate,
        timeZone,
        completed: false,
        locked: false,
        cancelled: false,
        now: new Date(instant),
      }),
    ).toBeNull()
  },
)

it('blocks only dates before the athlete-local day for ordinary workouts', () => {
  expect(
    publicationUnavailableReason({
      localDate: '2026-12-07',
      timeZone: 'Asia/Tokyo',
      completed: false,
      locked: false,
      cancelled: false,
      now: new Date('2026-12-07T15:01:00Z'),
    }),
  ).toBe('PAST')
  expect(
    publicationUnavailableReason({
      localDate: '2026-12-09',
      timeZone: 'Asia/Tokyo',
      completed: false,
      locked: false,
      cancelled: false,
      now: new Date('2026-12-07T15:01:00Z'),
    }),
  ).toBeNull()
})

it.each([
  [{ completed: true, locked: false, cancelled: false }, 'COMPLETED'],
  [{ completed: false, locked: true, cancelled: false }, 'LOCKED'],
  [{ completed: false, locked: false, cancelled: true }, null],
] as const)('preserves completion, lock and cancellation precedence: %s', (state, expected) => {
  expect(
    publicationUnavailableReason({
      localDate: '2026-12-01',
      timeZone: 'Asia/Tokyo',
      ...state,
      now: new Date('2026-12-07T15:01:00Z'),
    }),
  ).toBe(expected)
})
