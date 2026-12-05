import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { assertFeasibleProgression, GoalFeasibilityError } from './feasibility'
import {
  evaluateGoalFeasibility,
  type FeasibilityContext,
  type FeasibilityGoal,
} from '@/lib/goal-feasibility'
import { unknownFeasibilityContext } from '@/lib/goal-feasibility.fixtures'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'

const novice: FeasibilityContext = { ...unknownFeasibilityContext, background: 'new_runner' }
const goal: FeasibilityGoal = {
  type: 'COMPLETION',
  distanceMeters: 5000,
  targetTimeSeconds: null,
  targetCount: null,
  measurementWindow: null,
  targetDate: '2027-02-06',
}
const session = (date: string, distance: number, cancelled = false) => ({
  scheduledDate: date,
  cancelled,
  definition: {
    schemaVersion: 1,
    name: 'Synthetic starter workout',
    sport: 'RUNNING',
    steps: [
      {
        type: 'step',
        termination: { type: 'distance', distanceMeters: distance },
        target: { type: 'free' },
      },
    ],
  } satisfies WorkoutDefinition,
})
const feasibility = (context: FeasibilityContext) => ({
  context,
  assessment: evaluateGoalFeasibility(goal, context),
})
describe('RUN-97 proposed-workout safety, independent of LLM prose', () => {
  it('checks the starter load of newly created workouts on today as well as future dates', () => {
    const today = novice.today
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [session(today, 15000)], {
        includeToday: true,
      }),
    ).toThrow(GoalFeasibilityError)
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [session(today, 3000)], {
        includeToday: true,
      }),
    ).not.toThrow()
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [session(today, 15000)]),
    ).not.toThrow()
  })
  it('rejects clearly excessive first sessions and weekly totals for a confirmed novice', () => {
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [session('2026-12-07', 15000)]),
    ).toThrow(GoalFeasibilityError)
    expect(() =>
      assertFeasibleProgression(
        feasibility(novice),
        ['07', '08', '09', '10'].map((day) => session(`2026-12-${day}`, 8000)),
      ),
    ).toThrow(GoalFeasibilityError)
  })
  it('does not infer novice or erase recorded experience from absent source data', () => {
    expect(() =>
      assertFeasibleProgression(feasibility(unknownFeasibilityContext), [
        session('2026-12-07', 15000),
      ]),
    ).not.toThrow()
    const established = {
      ...novice,
      evidence: { ...novice.evidence, recentRuns: 6, longestRunMeters: 20000 },
    }
    expect(() =>
      assertFeasibleProgression(feasibility(established), [session('2026-12-07', 15000)]),
    ).not.toThrow()
  })
  it('does not waive starter load guardrails from one assessment result', () => {
    const oneAssessment = {
      ...novice,
      evidence: { ...novice.evidence, recentRuns: 1, longestRunMeters: 10000 },
    }
    expect(() =>
      assertFeasibleProgression(feasibility(oneAssessment), [session('2026-12-07', 15000)]),
    ).toThrow(GoalFeasibilityError)
  })
  it('counts only running distance in single-session and weekly starter limits', () => {
    const crossTraining = (sport: WorkoutDefinition['sport']) => ({
      ...session('2026-12-07', 30000),
      definition: { ...session('2026-12-07', 30000).definition, sport },
    })
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [
        crossTraining('CYCLING'),
        crossTraining('SWIMMING'),
        crossTraining('WALKING'),
        crossTraining('OTHER'),
        ...['08', '09', '10'].map((day) => session(`2026-12-${day}`, 8000)),
      ]),
    ).not.toThrow()
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [
        crossTraining('CYCLING'),
        ...['08', '09', '10', '11'].map((day) => session(`2026-12-${day}`, 8000)),
      ]),
    ).toThrow(GoalFeasibilityError)
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [crossTraining('RUNNING')]),
    ).toThrow(GoalFeasibilityError)
  })
  it('keeps cancelled/completed dates immutable and separates calendar weeks', () => {
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [
        session('2026-12-04', 15000),
        session('2026-12-07', 15000, true),
      ]),
    ).not.toThrow()
    expect(() =>
      assertFeasibleProgression(feasibility(novice), [
        session('2026-12-06', 8000),
        session('2026-12-07', 8000),
      ]),
    ).not.toThrow()
  })
})
