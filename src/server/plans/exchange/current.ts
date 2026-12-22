import 'server-only'

import type { Goal, Prisma } from '@prisma/client'
import { goalInputSchema, legacyGoalInputSchema } from '@/lib/goals'
import type { ExchangeRequest } from '@/schemas/plan-exchange.v1'
import { ownedWhere, type OwnerContext } from '@/server/authorization/ownership'
import { workoutCompletionAt, type WorkoutCompletion } from '../completion'

export function currentExchangeGoal(goal: Goal) {
  return goalInputSchema.parse({
    name: goal.name,
    type: goal.type,
    distanceMeters: goal.distanceMeters?.toNumber() ?? null,
    targetTimeSeconds: goal.targetTimeSeconds,
    targetCount: goal.targetCount,
    measurementWindow: goal.measurementWindow,
    surface: goal.surface,
    elevationGainM: goal.elevationGainM,
    durationWeeks: goal.durationWeeks,
  })
}

export function exchangeGoalIsCurrent(request: ExchangeRequest, goal: Goal) {
  const { durationWeeks, ...legacyGoal } = currentExchangeGoal(goal)
  void durationWeeks
  const comparable =
    request.schemaVersion === 1
      ? legacyGoalInputSchema.parse({
          ...legacyGoal,
          targetDate: 'targetDate' in request.goal ? request.goal.targetDate : null,
        })
      : currentExchangeGoal(goal)
  return JSON.stringify(comparable) === JSON.stringify(request.goal)
}

export function exchangeCompletionsAreCurrent(
  request: ExchangeRequest,
  rows: { workoutId: string; workout: WorkoutCompletion }[],
) {
  if (request.mode !== 'refresh') return true
  const prior = new Map(rows.map((row) => [row.workoutId, row]))
  return request.currentApprovedRevision.workouts.every((snapshot) => {
    const current = prior.get(snapshot.workoutId)
    return (
      !!current &&
      (workoutCompletionAt(current.workout)?.getTime() ?? null) ===
        (snapshot.completedAt ? Date.parse(snapshot.completedAt) : null)
    )
  })
}

/** A later skip supersedes a previous completed assessment for initial planning. */
export async function latestInitialAssessment(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  goalId: string | null,
  draftId: string,
) {
  return tx.goalAssessment.findFirst({
    where: ownedWhere(owner, {
      setup: { goalId, draftId },
      status: { in: ['READY_TO_PLAN', 'SKIPPED'] },
    }),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
}
