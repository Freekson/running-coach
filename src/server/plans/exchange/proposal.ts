import 'server-only'

import { planConstraintsSchema, type PlanConstraints } from '@/lib/plan-constraints'
import type { PlanRefreshPreview, RefreshDiff } from '@/lib/plan-import'
import type { ExchangeResponse } from '@/schemas/plan-exchange.v1'
import {
  macroPlanSchema,
  scheduledPlanWorkoutSchema,
  type PlanContent,
} from '@/schemas/plan-content.v1'
import {
  localToday,
  mergePlanWorkouts,
  planWorkoutReplacementOptions,
  validatePlanContent,
  PlanValidationError,
} from '../content'
import { projectMacroPlan, type StoredCommitment } from './refresh-context'

type ProposalConstraints = Omit<PlanConstraints, 'sessionsPerWeek' | 'maxSessionMinutes'> &
  Partial<Pick<PlanConstraints, 'sessionsPerWeek' | 'maxSessionMinutes'>>

function normalizeConstraints(input: ProposalConstraints): PlanConstraints {
  return planConstraintsSchema.parse({
    ...input,
    sessionsPerWeek: input.sessionsPerWeek ?? Math.min(3, input.availableWeekdays.length),
    maxSessionMinutes: input.maxSessionMinutes ?? null,
  })
}

/** Use complete persisted definitions, never the privacy projection in an AI request. */
export function buildImportProposal(
  rows: StoredCommitment[],
  response: ExchangeResponse,
  rawConstraints: ProposalConstraints,
  now: Date,
  approvedMacro?: unknown,
  targetDate: string | null = null,
) {
  const constraints = normalizeConstraints(rawConstraints)
  if (
    response.mode === 'refresh' &&
    response.macroPlan.startDate !== macroPlanSchema.parse(approvedMacro).startDate
  )
    throw new PlanValidationError('Refresh must preserve the approved Plan start date')
  const previous = rows.map((row) => ({
    ...scheduledPlanWorkoutSchema.parse({
      workoutId: row.workoutId,
      scheduledDate: row.scheduledDate.toISOString().slice(0, 10),
      definition: row.definition,
      cancelled: row.cancelled,
    }),
    timezone: row.timezone,
    ...(row.skipped ? { skipped: true } : {}),
  }))
  const schedule = new Map(previous.map((w) => [w.workoutId, w]))
  if (response.mode === 'initial') {
    for (const w of response.workouts)
      schedule.set(w.workoutId, { ...w, cancelled: false, timezone: constraints.timezone })
  } else {
    const protectedIds = new Set(
      rows
        .filter((row) => row.workout.completedAt || row.workout.lockedAt)
        .map((row) => row.workoutId),
    )
    for (const entry of response.operations) {
      const old = schedule.get(entry.workoutId)
      if (
        old &&
        (old.skipped ||
          protectedIds.has(old.workoutId) ||
          old.scheduledDate < localToday(old.timezone, now))
      )
        throw new PlanValidationError('Past, completed or locked workouts cannot be changed')
      if (entry.operation === 'cancel') {
        if (!old) throw new Error('Validated cancellation must reference a persisted workout')
        schedule.set(entry.workoutId, { ...old, cancelled: true })
      } else {
        schedule.set(entry.workoutId, {
          workoutId: entry.workoutId,
          scheduledDate: entry.scheduledDate,
          definition: entry.definition,
          cancelled: false,
          timezone: old?.timezone ?? constraints.timezone,
        })
      }
    }
  }
  const inWindow = (w: { scheduledDate: string }) =>
    w.scheduledDate >= response.detailWindow.startDate &&
    w.scheduledDate <= response.detailWindow.endDate
  const incomingWorkouts =
    response.mode === 'initial'
      ? response.workouts
      : response.operations.filter((entry) => entry.operation !== 'cancel')
  const content: PlanContent = {
    schemaVersion: response.schemaVersion === 3 ? 2 : response.schemaVersion,
    // RUN-38 refreshes near-term detail. Withheld labels must never replace the saved strategy.
    macroPlan:
      response.mode === 'refresh' &&
      (response.schemaVersion === 1 ||
        JSON.stringify(response.macroPlan) === JSON.stringify(projectMacroPlan(approvedMacro)))
        ? macroPlanSchema.parse(approvedMacro)
        : response.macroPlan,
    detailWindow: response.detailWindow,
    // Refresh operations are the only future commitments carried into the new
    // prescription. The merge below tombstones every omitted mutable future
    // commitment, including commitments outside this bounded detail window.
    workouts: incomingWorkouts
      .filter((w) => inWindow(w))
      .map((w) => ({
        workoutId: w.workoutId,
        scheduledDate: w.scheduledDate,
        definition: w.definition,
        cancelled: false,
      })),
  }
  validatePlanContent(content, constraints, targetDate)
  const locks = rows.map((w) => ({ id: w.workoutId, ...w.workout }))
  const replacement = planWorkoutReplacementOptions(
    previous,
    locks,
    constraints.timezone,
    now,
    response.mode === 'initial',
  )
  const workouts = mergePlanWorkouts(previous, content, constraints, locks, now, replacement)
  const old = new Map(previous.map((w) => [w.workoutId, w]))
  const changes: RefreshDiff[] = workouts
    .filter(
      (w) =>
        inWindow(w) ||
        (old.has(w.workoutId) && inWindow(old.get(w.workoutId)!)) ||
        (w.cancelled && old.get(w.workoutId) && !old.get(w.workoutId)!.cancelled),
    )
    .map((after) => {
      const before = old.get(after.workoutId) ?? null
      const kind: RefreshDiff['kind'] = !before
        ? 'created'
        : JSON.stringify(before) === JSON.stringify(after)
          ? 'unchanged'
          : !before.cancelled && after.cancelled
            ? 'canceled'
            : 'changed'
      return { workoutId: after.workoutId, kind, before, after }
    })
    .sort(
      (a, b) =>
        a.after.scheduledDate.localeCompare(b.after.scheduledDate) ||
        a.workoutId.localeCompare(b.workoutId),
    )
  const refresh: PlanRefreshPreview = {
    macroPlan: content.macroPlan,
    changes,
    schedule: workouts.filter(inWindow),
    retainedOutsideWindow: workouts.filter((w) => !inWindow(w) && !w.cancelled).length,
  }
  return { content, workouts, refresh, allowNewToday: replacement.allowNewToday }
}
