import { expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { allPlanWorkoutsCompleted } from './automatic-completion'
import { contentFixture, constraintsFixture } from './fixtures'
const completedAt = new Date('2026-12-06T10:00:00Z')
const content = contentFixture()
const strategy = { schemaVersion: content.schemaVersion, macroPlan: content.macroPlan }
const full = {
  ...strategy,
  detailWindow: { startDate: '2090-03-04', endDate: '2090-03-31' },
  constraints: constraintsFixture,
  goal: {},
}
const blocks = [
  { ...full, detailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' } },
  { ...full, detailWindow: { startDate: '2090-01-29', endDate: '2090-02-25' } },
  { ...full, detailWindow: { startDate: '2090-02-26', endDate: '2090-03-25' } },
  full,
]
const row = {
  workoutId: content.workouts[0].workoutId,
  cancelled: false,
  workout: {
    completedAt,
    completionAt: completedAt,
    completionFromActivity: false,
    completedActivityId: null,
  },
}
it('requires a nonempty plan, full approved coverage and every required workout completed', () => {
  expect(allPlanWorkoutsCompleted({ ...full, detailWindow: content.detailWindow }, [row])).toBe(
    false,
  )
  expect(allPlanWorkoutsCompleted(full, [], blocks)).toBe(false)
  expect(
    allPlanWorkoutsCompleted(
      full,
      [row, { ...row, workout: { ...row.workout, completedAt: null, completionAt: null } }],
      blocks,
    ),
  ).toBe(false)
  expect(allPlanWorkoutsCompleted(full, [row], blocks)).toBe(true)
  expect(allPlanWorkoutsCompleted(null, [row])).toBe(false)
})
it('does not count skipped, locked-only or corrected activity outcomes as completion', () => {
  expect(
    allPlanWorkoutsCompleted(
      { ...full, skippedWorkoutIds: [row.workoutId] },
      [{ ...row, cancelled: true }],
      blocks,
    ),
  ).toBe(false)
  expect(
    allPlanWorkoutsCompleted(
      full,
      [{ ...row, workout: { ...row.workout, completionFromActivity: true } }],
      blocks,
    ),
  ).toBe(false)
  expect(
    allPlanWorkoutsCompleted(
      full,
      [{ ...row, workout: { ...row.workout, completedAt: null, completionAt: null } }],
      blocks,
    ),
  ).toBe(false)
  expect(
    allPlanWorkoutsCompleted(
      full,
      [row, { ...row, workoutId: 'replaced-workout', cancelled: true }],
      blocks,
    ),
  ).toBe(true)
})

it('requires contiguous approved coverage of the entire macro period, including rest days', () => {
  expect(allPlanWorkoutsCompleted(full, [row])).toBe(false)
  expect(allPlanWorkoutsCompleted(full, [row], [blocks[0], full])).toBe(false)
  expect(allPlanWorkoutsCompleted(full, [row], [blocks[1], blocks[2], full])).toBe(false)
  const gap = { ...blocks[1], detailWindow: { ...blocks[1].detailWindow, startDate: '2090-01-30' } }
  expect(allPlanWorkoutsCompleted(full, [row], [blocks[0], gap, blocks[2], full])).toBe(false)
  expect(allPlanWorkoutsCompleted(full, [row], [full, blocks[2], blocks[0], blocks[1], full])).toBe(
    true,
  )
  expect(allPlanWorkoutsCompleted(full, [row], [null, blocks[0], full])).toBe(false)
  const single = {
    ...full,
    macroPlan: { ...full.macroPlan, startDate: full.detailWindow.startDate },
  }
  expect(allPlanWorkoutsCompleted(single, [row])).toBe(true)
})
