import 'server-only'
import { skipWorkoutSchema, calendarToday } from '@/lib/training-calendar'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import {
  ownerId,
  ownedWhere,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { scheduledPlanWorkoutSchema } from './content'
import { planTransaction, PlanConflictError, assertActivePlan } from './transaction'
import { appendCalendarEdit, CalendarEditError } from './calendar'
import { calendarPublicationState } from './calendar-publication'
import { workoutCompletionAt } from './completion'

export async function skipCalendarWorkout(owner: OwnerContext, input: unknown, now = new Date()) {
  const userId = ownerId(owner)
  const command = skipWorkoutSchema.parse(input)
  return planTransaction(async (tx) => {
    const plan = await tx.trainingPlan.findFirst({
      where: ownedWhere(owner, { id: command.planId }),
    })
    if (!plan) throw new OwnedResourceNotFoundError()
    assertActivePlan(plan)
    if (plan.currentRevisionId !== command.expectedRevisionId) throw new PlanConflictError()
    const base = await tx.planRevision.findFirst({
      where: ownedWhere(owner, { id: command.expectedRevisionId, planId: plan.id }),
      include: {
        sourceDraft: { select: { validatedGoalUpdatedAt: true } },
        workouts: { include: { workout: true } },
      },
    })
    if (!base) throw new OwnedResourceNotFoundError()
    const member = base.workouts.find((row) => row.workoutId === command.workoutId)
    if (!member) throw new OwnedResourceNotFoundError()
    const snapshot = planSnapshotSchema.parse(base.snapshot)
    const receipt = await tx.workoutPublication.findUnique({
      where: {
        userId_provider_localWorkoutId: {
          userId,
          provider: 'INTERVALS',
          localWorkoutId: member.workoutId,
        },
      },
    })
    const provider = calendarPublicationState(receipt)
    if (snapshot.skippedWorkoutIds?.includes(member.workoutId) && member.cancelled)
      return { revisionId: base.id, providerCancellationRequired: provider.cancellationRequired }
    if (provider.recoveryRequired)
      throw new CalendarEditError(
        'Resolve the pending Intervals.icu delivery before skipping this workout.',
      )
    const date = member.scheduledDate.toISOString().slice(0, 10)
    if (
      member.cancelled ||
      workoutCompletionAt(member.workout) ||
      member.workout.lockedAt ||
      date < calendarToday(member.timezone, now)
    )
      throw new CalendarEditError('Past, completed, locked or canceled workouts cannot be skipped.')
    if (date < snapshot.detailWindow.startDate || date > snapshot.detailWindow.endDate)
      throw new CalendarEditError('Skip workouts within the approved detail window.')
    const workouts = base.workouts.map((row) => ({
      ...scheduledPlanWorkoutSchema.parse({
        workoutId: row.workoutId,
        scheduledDate: row.scheduledDate.toISOString().slice(0, 10),
        definition: row.definition,
        cancelled: row.workoutId === member.workoutId || row.cancelled,
      }),
      timezone: row.timezone,
    }))
    const nextSnapshot = {
      ...snapshot,
      skippedWorkoutIds: [...new Set([...(snapshot.skippedWorkoutIds ?? []), member.workoutId])],
    }
    const revisionId = await appendCalendarEdit(
      tx,
      owner,
      plan,
      base,
      workouts,
      nextSnapshot,
      member.workoutId,
    )
    return { revisionId, providerCancellationRequired: provider.cancellationRequired }
  })
}
