import { expect, it, vi } from 'vitest'
import type { GoalRecord } from '@/lib/goals'
vi.mock('server-only', () => ({}))
import { planCompletionReached } from './automatic-completion'

const goal: GoalRecord = {
  id: 'goal',
  name: 'Synthetic goal',
  type: 'COMPLETION',
  distanceMeters: 10000,
  targetTimeSeconds: null,
  targetCount: null,
  measurementWindow: null,
  durationWeeks: null,
  surface: 'ANY',
  elevationGainM: null,
  archived: false,
}

it.each([false, true])(
  'does not automatically complete a plan without a goal, achievement=%s',
  (achieved) => {
    expect(planCompletionReached(null, achieved, '2026-01-01', 'UTC', new Date('2035-01-01'))).toBe(
      false,
    )
  },
)

it.each(['COMPLETION', 'PERFORMANCE', 'VOLUME'] as const)(
  'completes %s only when activity evidence establishes Goal achievement',
  (type) => {
    for (const now of [new Date('2026-01-01'), new Date('2030-01-01')]) {
      expect(planCompletionReached({ ...goal, type }, false, '2026-01-01', 'UTC', now)).toBe(false)
      expect(planCompletionReached({ ...goal, type }, true, '2026-01-01', 'UTC', now)).toBe(true)
    }
  },
)

it.each([false, true])(
  'ends consistency after Duration regardless of achievement=%s',
  (achieved) => {
    const consistency: GoalRecord = { ...goal, type: 'CONSISTENCY', durationWeeks: 8 }
    expect(
      planCompletionReached(
        consistency,
        achieved,
        '2026-10-12',
        'UTC',
        new Date('2026-12-06T23:59:59Z'),
      ),
    ).toBe(false)
    expect(
      planCompletionReached(
        consistency,
        achieved,
        '2026-10-12',
        'UTC',
        new Date('2026-12-07T00:00:00Z'),
      ),
    ).toBe(true)
  },
)

it('uses local calendar weeks across DST, rather than elapsed milliseconds', () => {
  const consistency: GoalRecord = { ...goal, type: 'CONSISTENCY', durationWeeks: 2 }
  expect(
    planCompletionReached(
      consistency,
      true,
      '2026-03-02',
      'America/New_York',
      new Date('2026-03-16T03:59:59Z'),
    ),
  ).toBe(false)
  expect(
    planCompletionReached(
      consistency,
      false,
      '2026-03-02',
      'America/New_York',
      new Date('2026-03-16T04:00:00Z'),
    ),
  ).toBe(true)
})

it('keeps a legacy consistency Plan active until its Duration is explicitly repaired', () => {
  const now = new Date('2030-01-01')
  expect(
    planCompletionReached({ ...goal, type: 'CONSISTENCY' }, true, '2026-01-01', 'UTC', now),
  ).toBe(false)
  expect(
    planCompletionReached(
      { ...goal, type: 'CONSISTENCY', durationWeeks: 8, needsMeasurementRepair: true },
      true,
      '2026-01-01',
      'UTC',
      now,
    ),
  ).toBe(false)
})
