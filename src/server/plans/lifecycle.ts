import 'server-only'
import { reconcilePlanCompletion } from './automatic-completion'
import { getPrismaClient } from '@/server/db/client'
import {
  ownedIdWhere,
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { deleteDraftSchema, endPlanSchema, planCleanupSchema } from '@/lib/plan-lifecycle'
import { healthLocalDay } from '@/lib/health-history'
import {
  planTransaction,
  PlanConflictError,
  PlanStateError,
  TerminalPlanError,
} from './transaction'
import { createIntervalsPublicationService } from '@/server/intervals/publication'
import { readTerminalCleanupWorkout } from './publication'
import { isStalePublication } from '@/lib/workout-publication'

export async function deletePlanDraft(owner: OwnerContext, input: unknown) {
  ownerId(owner)
  const command = deleteDraftSchema.parse(input)
  return planTransaction(async (tx) => {
    const draft = await tx.planDraft.findFirst({ where: ownedIdWhere(owner, command.draftId) })
    if (!draft) throw new OwnedResourceNotFoundError()
    if (draft.state === 'APPROVED') throw new PlanStateError()
    if (draft.version !== command.expectedVersion) throw new PlanConflictError()
    const assessment = await tx.goalAssessment.findFirst({
      where: ownedWhere(owner, {
        setup: { draftId: draft.id },
        status: { in: ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'] },
      }),
      select: { id: true },
    })
    if (assessment)
      throw new PlanStateError(
        'Complete the assessment and create your plan before deleting this draft.',
      )
    await tx.planSetup.updateMany({
      where: ownedWhere(owner, { draftId: draft.id }),
      data: { draftId: null },
    })
    const deleted = await tx.planDraft.deleteMany({
      where: ownedWhere(owner, {
        id: draft.id,
        version: command.expectedVersion,
        state: { not: 'APPROVED' },
      }),
    })
    if (deleted.count !== 1) throw new PlanConflictError()
    return { draftId: draft.id }
  })
}

export async function endTrainingPlan(owner: OwnerContext, input: unknown, now = new Date()) {
  ownerId(owner)
  const command = endPlanSchema.parse(input)
  return planTransaction(async (tx) => {
    await reconcilePlanCompletion(tx, owner, command.planId, now)
    const plan = await tx.trainingPlan.findFirst({ where: ownedIdWhere(owner, command.planId) })
    if (!plan) throw new OwnedResourceNotFoundError()
    if (plan.currentRevisionId !== command.expectedRevisionId) throw new PlanConflictError()
    if (plan.status === command.status) return { changed: false }
    if (plan.status !== 'ACTIVE') throw new TerminalPlanError()
    const changed = await tx.trainingPlan.updateMany({
      where: ownedWhere(owner, {
        id: plan.id,
        currentRevisionId: command.expectedRevisionId,
        status: 'ACTIVE' as const,
      }),
      data: {
        status: 'CANCELED',
        completionSource: null,
        endedAt: now,
        remoteCleanupRequested: true,
      },
    })
    if (changed.count !== 1) throw new PlanConflictError()
    return { changed: true }
  })
}

const cleanupPublication = createIntervalsPublicationService(readTerminalCleanupWorkout)

/** Explicit remote removal only. No revision, workout, goal or activity is deleted. */
export async function cleanupEndedPlan(owner: OwnerContext, input: unknown, now = new Date()) {
  ownerId(owner)
  const command = planCleanupSchema.parse(input)
  const rows = await planTransaction(async (tx) => {
    const plan = await tx.trainingPlan.findFirst({ where: ownedIdWhere(owner, command.planId) })
    if (!plan) throw new OwnedResourceNotFoundError()
    if (plan.status === 'ACTIVE' || plan.currentRevisionId !== command.expectedRevisionId)
      throw new PlanConflictError()
    await tx.trainingPlan.update({
      where: ownedIdWhere(owner, plan.id),
      data: { remoteCleanupRequested: true, remoteCleanupFinishedAt: null },
    })
    const members = await tx.planRevisionWorkout.findMany({
      where: ownedWhere(owner, { planId: plan.id, revisionId: command.expectedRevisionId }),
      include: { workout: true },
    })
    return members
  })
  const prisma = await getPrismaClient()
  let errorCode: string | null = null
  for (const row of rows) {
    try {
      let receipt = await prisma.workoutPublication.findUnique({
        where: {
          userId_provider_localWorkoutId: {
            userId: ownerId(owner),
            provider: 'INTERVALS',
            localWorkoutId: row.workoutId,
          },
        },
      })
      if (!receipt) continue
      if (receipt.pendingWrite || receipt.leaseToken || receipt.status === 'RUNNING') {
        const recovered = await cleanupPublication.dispatch(owner, {
          publicationId: receipt.id,
          publishRevision: receipt.publishRevision,
        })
        if (recovered.status !== 'SUCCESS' && !isStalePublication(recovered)) {
          errorCode = recovered.errorCode ?? 'RECOVERY_REQUIRED'
          continue
        }
        receipt = await prisma.workoutPublication.findUniqueOrThrow({
          where: { id: receipt.id, userId: ownerId(owner) },
        })
      }
      if (
        row.workout.completedAt ||
        row.workout.lockedAt ||
        row.scheduledDate.toISOString().slice(0, 10) <=
          healthLocalDay(now.toISOString(), row.timezone)
      )
        continue
      const queued = await cleanupPublication.queue(owner, {
        localWorkoutId: row.workoutId,
        expectedRevisionId: command.expectedRevisionId,
        expectedPublishRevision: receipt.publishRevision,
      })
      const result = await cleanupPublication.dispatch(owner, {
        publicationId: queued.id,
        publishRevision: queued.publishRevision,
      })
      if (result.status !== 'SUCCESS' || result.operation !== 'CANCEL')
        errorCode = result.errorCode ?? 'RECOVERY_REQUIRED'
    } catch {
      errorCode = 'RECOVERY_REQUIRED'
    }
  }
  await prisma.trainingPlan.update({
    where: ownedIdWhere(owner, command.planId),
    data: { remoteCleanupErrorCode: errorCode, remoteCleanupFinishedAt: errorCode ? null : now },
  })
  return { finished: errorCode === null }
}
