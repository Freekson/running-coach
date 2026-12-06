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
it('requires the final detailed block, a nonempty plan and every required workout completed', () => {
  expect(allPlanWorkoutsCompleted({ ...full, detailWindow: content.detailWindow }, [row])).toBe(
    false,
  )
  expect(allPlanWorkoutsCompleted(full, [])).toBe(false)
  expect(
    allPlanWorkoutsCompleted(full, [
      row,
      { ...row, workout: { ...row.workout, completedAt: null, completionAt: null } },
    ]),
  ).toBe(false)
  expect(allPlanWorkoutsCompleted(full, [row])).toBe(true)
  expect(allPlanWorkoutsCompleted(null, [row])).toBe(false)
})
it('does not count skipped, locked-only or corrected activity outcomes as completion', () => {
  expect(
    allPlanWorkoutsCompleted({ ...full, skippedWorkoutIds: [row.workoutId] }, [
      { ...row, cancelled: true },
    ]),
  ).toBe(false)
  expect(
    allPlanWorkoutsCompleted(full, [
      { ...row, workout: { ...row.workout, completionFromActivity: true } },
    ]),
  ).toBe(false)
  expect(
    allPlanWorkoutsCompleted(full, [
      { ...row, workout: { ...row.workout, completedAt: null, completionAt: null } },
    ]),
  ).toBe(false)
  expect(
    allPlanWorkoutsCompleted(full, [
      row,
      { ...row, workoutId: 'replaced-workout', cancelled: true },
    ]),
  ).toBe(true)
})
