import 'server-only'
import { addHealthDays } from '@/lib/health-history'
import { estimateWorkout } from '@/lib/workout-estimate'
import type { PlanConstraints } from '@/lib/plan-constraints'
import { assessmentPrescriptionSchema, type PlanCalibrationContext } from '@/lib/plan-assessment'
import type { WorkoutDefinition, WorkoutNode } from '@/schemas/workout-definition.v1'
import type { ScheduledPlanWorkout } from '@/schemas/plan-content.v1'
import { PlanValidationError } from '../content'
export class AssessmentValidationError extends PlanValidationError {}

/** A bounded easy observation, not a test of maximal physiological capacity. */
export function initialAssessmentPrescription(
  workoutId: string,
  startDate: string,
  constraints: PlanConstraints,
  options: {
    runningBackground?: 'new_runner' | 'returning_runner' | 'currently_training' | 'unknown'
    continuousRunning?: 'yes' | 'no' | 'unsure'
  } = {},
) {
  let scheduledDate = startDate
  for (let day = 0; day < 7; day++) {
    if (constraints.availableWeekdays.includes(new Date(`${scheduledDate}T00:00:00Z`).getUTCDay()))
      break
    scheduledDate = addHealthDays(scheduledDate, 1)
  }
  const duration = Math.min(20, constraints.maxSessionMinutes ?? 20) * 60
  const runWalk = options.continuousRunning === 'no' || options.runningBackground === 'new_runner'
  const walk = runWalk ? Math.min(300, duration / 4) : 0
  const active = duration - walk * 2
  const step = (name: string, seconds: number): WorkoutNode => ({
    type: 'step',
    name,
    termination: { type: 'time', durationSeconds: seconds },
    target: { type: 'free' },
  })
  const cycles = Math.max(1, Math.floor(active / 150))
  const run = Math.min(60, active / cycles / 2)
  const definition: WorkoutDefinition = {
    schemaVersion: 1,
    name: runWalk ? 'Optional easy run walk assessment' : 'Optional easy running assessment',
    sport: 'RUNNING',
    steps: [
      ...(walk > 0 ? [step('Optional easy warm up walk', walk)] : []),
      ...(runWalk
        ? [
            {
              type: 'repeat' as const,
              count: cycles,
              steps: [
                step('Easy jog slow down walk or stop whenever needed', run),
                step('Easy walk recover fully or stop when needed', active / cycles - run),
              ],
            },
          ]
        : [step('Easy conversational running walk or stop whenever needed', active)]),
      ...(walk > 0 ? [step('Optional easy cool down walk', walk)] : []),
    ],
  }
  return assessmentPrescriptionSchema.parse({
    kind: 'INITIAL_ASSESSMENT',
    workoutId,
    scheduledDate,
    definition,
  })
}

export function validateInitialAssessment(
  prescription: unknown,
  workouts: readonly ScheduledPlanWorkout[],
) {
  const expected = assessmentPrescriptionSchema.parse(prescription)
  const first = [...workouts]
    .filter((w) => !w.cancelled)
    .sort(
      (a, b) =>
        a.scheduledDate.localeCompare(b.scheduledDate) || a.workoutId.localeCompare(b.workoutId),
    )[0]
  if (
    !first ||
    first.workoutId !== expected.workoutId ||
    first.scheduledDate !== expected.scheduledDate ||
    JSON.stringify(first.definition) !== JSON.stringify(expected.definition)
  )
    throw new AssessmentValidationError(
      'Keep the issued easy INITIAL_ASSESSMENT as the first workout, with its exact steps and date. It is not an all-out test.',
    )
}

function hasPrescribedIntensity(nodes: readonly WorkoutNode[]): boolean {
  return nodes.some((node) =>
    node.type === 'repeat' ? hasPrescribedIntensity(node.steps) : node.target.type !== 'free',
  )
}

/** A single easy observation or concerning feedback cannot justify a load/intensity jump. */
export function assertConservativeCalibration(
  previous: readonly ScheduledPlanWorkout[],
  proposed: readonly ScheduledPlanWorkout[],
  window: { startDate: string; endDate: string },
  conservative: boolean,
) {
  if (!conservative) return
  const prior = previous.filter((w) => !w.cancelled)
  const byId = new Map(prior.map((w) => [w.workoutId, w]))
  const incoming = proposed.filter(
    (w) => !w.cancelled && w.scheduledDate >= window.startDate && w.scheduledDate <= window.endDate,
  )
  const changed = incoming.filter(
    (w) =>
      JSON.stringify(w.definition) !== JSON.stringify(byId.get(w.workoutId)?.definition) ||
      w.scheduledDate !== byId.get(w.workoutId)?.scheduledDate,
  )
  if (!changed.length) return
  if (changed.some((w) => hasPrescribedIntensity(w.definition.steps)))
    throw new AssessmentValidationError(
      'Use easy effort-based changes for this refinement. One easy result or concerning feedback cannot establish new exact pace or heart-rate targets.',
    )
  const baseline = prior.map((w) => estimateWorkout(w.definition))
  const maxDuration = Math.max(
    0,
    ...baseline.filter((e) => !e.durationSeconds.incomplete).map((e) => e.durationSeconds.max),
  )
  const maxDistance = Math.max(
    0,
    ...baseline.filter((e) => !e.distanceMeters.incomplete).map((e) => e.distanceMeters.max),
  )
  for (const workout of changed) {
    const estimate = estimateWorkout(workout.definition)
    if (
      (!estimate.durationSeconds.incomplete && estimate.durationSeconds.max > maxDuration) ||
      (!estimate.distanceMeters.incomplete && estimate.distanceMeters.max > maxDistance) ||
      (estimate.durationSeconds.incomplete && estimate.distanceMeters.incomplete)
    )
      throw new AssessmentValidationError(
        'Keep this refinement conservative: do not increase the longest approved session from a single result or concerning feedback.',
      )
  }
  const weekly = (
    workouts: readonly ScheduledPlanWorkout[],
    key: 'durationSeconds' | 'distanceMeters',
  ) => {
    const totals = new Map<string, number>()
    for (const workout of workouts.filter((w) => !w.cancelled)) {
      const estimate = estimateWorkout(workout.definition)[key]
      if (estimate.incomplete) continue
      const date = new Date(`${workout.scheduledDate}T00:00:00Z`)
      const monday = addHealthDays(workout.scheduledDate, -((date.getUTCDay() + 6) % 7))
      totals.set(monday, (totals.get(monday) ?? 0) + estimate.max)
    }
    return Math.max(0, ...totals.values())
  }
  for (const key of ['durationSeconds', 'distanceMeters'] as const)
    if (weekly(proposed, key) > weekly(prior, key))
      throw new AssessmentValidationError(
        'Keep weekly workload at or below the approved baseline for this conservative refinement.',
      )
}

export const calibrationGuidance: PlanCalibrationContext['guidance'] = [
  'Use observed stored results, not invented historical workouts. A change may be no change at all.',
  'A single easy observation does not establish VO2max, lactate threshold, race predictions or exact personalized pace or heart-rate zones.',
  'Keep changes conservative, respect goal feasibility, preserve completed and locked sessions and retain the full macro strategy.',
  'Pain, unusual discomfort, hard effort or stopping early call for caution, never a diagnosis or an aggressive increase. Concerning symptoms warrant medical evaluation.',
]
