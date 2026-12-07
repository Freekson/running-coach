import 'server-only'

import { calendarToday as localToday } from '@/lib/training-calendar'
import { planConstraintsSchema, type PlanConstraints } from '@/lib/plan-constraints'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { isLegacyMacro } from '@/schemas/plan-content.v1'
import type { PlanContent, ScheduledPlanWorkout } from '@/schemas/plan-content.v1'
export {
  planContentSchema,
  planUuidSchema,
  scheduledPlanWorkoutSchema,
} from '@/schemas/plan-content.v1'
export type { PlanContent, ScheduledPlanWorkout } from '@/schemas/plan-content.v1'

export class PlanValidationError extends Error {}

function dayNumber(date: string) {
  return Date.parse(`${date}T00:00:00Z`) / 86400000
}

export { localToday }

export function constraintsFromDraft(draft: {
  sessionsPerWeek: number
  availableWeekdays: number[]
  maxSessionMinutes: number | null
  eventDate?: Date | null
  startDate: Date | null
  timezone: string
}) {
  return planConstraintsSchema.parse({
    sessionsPerWeek: draft.sessionsPerWeek,
    ...(draft.eventDate ? { eventDate: draft.eventDate.toISOString().slice(0, 10) } : {}),
    availableWeekdays: draft.availableWeekdays,
    maxSessionMinutes: draft.maxSessionMinutes,
    timezone: draft.timezone,
    startDate: draft.startDate?.toISOString().slice(0, 10) ?? null,
  })
}

export function validatePlanContent(
  content: PlanContent,
  constraints: PlanConstraints,
  _legacyTargetDate: string | null = null,
) {
  void _legacyTargetDate
  const { macroPlan: macro, detailWindow: window } = content
  const fail = (message: string): never => {
    throw new PlanValidationError(message)
  }
  if (constraints.startDate && macro.startDate !== constraints.startDate)
    fail('Strategy must start at the plan start date')
  if (content.schemaVersion === 1 && isLegacyMacro(macro)) {
    if (macro.endDate < macro.startDate) fail('Legacy macro period must be ordered')
    let next = dayNumber(macro.startDate)
    for (const phase of macro.phases) {
      if (dayNumber(phase.startDate) !== next || phase.endDate < phase.startDate)
        fail('Legacy macro phases must cover the full period without gaps or overlap')
      next = dayNumber(phase.endDate) + 1
    }
    if (next !== dayNumber(macro.endDate) + 1) fail('Legacy phases must cover the full period')
  }
  if (content.schemaVersion === 2 && isLegacyMacro(macro))
    fail('Adaptive strategy requires relative phase estimates')
  if (content.schemaVersion === 1 && !isLegacyMacro(macro))
    fail('Legacy strategy requires its original date-bearing format')
  if (constraints.eventDate && window.endDate > constraints.eventDate)
    fail('Detail window extends beyond the event date')
  const length = dayNumber(window.endDate) - dayNumber(window.startDate) + 1
  if (length < 14 || length > 28) fail('Detail window must span 14 to 28 calendar days')
  if (
    window.startDate < macro.startDate ||
    (content.schemaVersion === 1 && isLegacyMacro(macro) && window.endDate > macro.endDate)
  )
    fail('Detail window must be within the macro period')
  const ids = new Set<string>()
  for (const workout of content.workouts) {
    if (ids.has(workout.workoutId)) fail('Workout IDs must be unique')
    ids.add(workout.workoutId)
    if (workout.scheduledDate < window.startDate || workout.scheduledDate > window.endDate)
      fail('Detailed workouts must be within the detail window')
  }
}

export type HistoricalWorkout = ScheduledPlanWorkout & { timezone: string; skipped?: boolean }
export type WorkoutLock = { id: string; completedAt: Date | null; lockedAt: Date | null }

function sameWorkout(a: HistoricalWorkout, b: HistoricalWorkout) {
  // Parsed schema property order is deterministic, independent of JSONB key order.
  return (
    a.scheduledDate === b.scheduledDate &&
    a.timezone === b.timezone &&
    a.cancelled === b.cancelled &&
    JSON.stringify(workoutDefinitionSchema.parse(a.definition)) ===
      JSON.stringify(workoutDefinitionSchema.parse(b.definition))
  )
}

// A refresh replaces only its future window; omitted future sessions become explicit cancellations.
export function mergePlanWorkouts(
  previous: HistoricalWorkout[],
  incoming: PlanContent,
  constraints: PlanConstraints,
  locks: WorkoutLock[],
  now: Date,
  options: { allowNewToday?: boolean } = {},
): HistoricalWorkout[] {
  const isPast = (workout: HistoricalWorkout) =>
    workout.scheduledDate <= localToday(workout.timezone, now)
  const fail = (): never => {
    throw new PlanValidationError('Past, completed or locked workouts cannot be changed')
  }
  const lockIds = new Set(locks.filter((w) => w.completedAt || w.lockedAt).map((w) => w.id))
  const completedIds = new Set(locks.filter((w) => w.completedAt).map((w) => w.id))
  const prior = new Map(previous.map((w) => [w.workoutId, w]))
  const result = new Map(prior)
  for (const old of previous) {
    if (
      old.scheduledDate >= incoming.detailWindow.startDate &&
      old.scheduledDate <= incoming.detailWindow.endDate &&
      !isPast(old) &&
      !lockIds.has(old.workoutId)
    )
      result.set(old.workoutId, { ...old, cancelled: true })
  }
  for (const w of incoming.workouts) {
    const old = prior.get(w.workoutId)
    // Existing identities keep their explicit session timezone through refresh.
    // New sessions inherit the draft timezone; calendar moves change a session zone.
    const next = {
      ...w,
      timezone: old?.timezone ?? constraints.timezone,
      ...(old?.skipped ? { skipped: true } : {}),
    }
    if (old && (old.skipped || isPast(old) || lockIds.has(w.workoutId))) {
      if (!sameWorkout(old, next)) fail()
    } else if (
      w.scheduledDate < localToday(next.timezone, now) ||
      (!options.allowNewToday && w.scheduledDate === localToday(next.timezone, now))
    )
      fail()
    result.set(w.workoutId, next)
  }
  // Retained sessions also belong to the new snapshot. A shorter horizon must
  // not leave an active future prescription outside its approved macro period.
  for (const workout of result.values()) {
    if (
      !workout.cancelled &&
      !isPast(workout) &&
      !completedIds.has(workout.workoutId) &&
      (workout.scheduledDate < incoming.macroPlan.startDate ||
        (incoming.schemaVersion === 1 &&
          isLegacyMacro(incoming.macroPlan) &&
          workout.scheduledDate > incoming.macroPlan.endDate) ||
        (constraints.eventDate != null && workout.scheduledDate > constraints.eventDate))
    ) {
      throw new PlanValidationError('Retained future workouts must be within the macro period')
    }
  }
  // Omitting protected sessions is preservation, not deletion.
  return [...result.values()].sort(
    (a, b) =>
      a.scheduledDate.localeCompare(b.scheduledDate) || a.workoutId.localeCompare(b.workoutId),
  )
}
