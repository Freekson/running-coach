import 'server-only'
import { reconcilePlanCompletion } from './automatic-completion'

import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import {
  isStalePublication,
  publicationStatusAt,
  publicationSummarySchema,
} from '@/lib/workout-publication'
import {
  revisionPublicationSchema,
  sendRevisionPublicationSchema,
  type RevisionPublicationPreview,
} from '@/lib/plan-publication'
import { planUuidSchema, scheduledPlanWorkoutSchema } from '@/schemas/plan-content.v1'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { getPrismaClient } from '@/server/db/client'
import {
  ownerId,
  ownedWhere,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { createIntervalsPublicationService } from '@/server/intervals/publication'
import { publicationUnavailableReason } from '@/server/intervals/publication-policy'
import {
  confirmedPublicationPayload,
  hasSettledSupersededIntent,
  needsPublicationRecovery,
  publicationOperation,
} from '@/server/intervals/publication-baseline'
import {
  approvedWorkoutSchema,
  publicationPayloadSchema,
  publicationPayloadHash,
  PublicationError,
  type ApprovedWorkoutReader,
} from '@/server/intervals/publication-contract'
import { planTransaction, PlanConflictError, assertActivePlan } from './transaction'
import { workoutCompletionAt } from './completion'
import { hasNoAssessmentPublicationEffect } from './assessment/skipped-publication'
import { assessmentDraftLimitConflict } from './assessment/draft-limits'
import { isAssessmentDeletionRequested } from './assessment/deletion-state'

/** Lock the current-revision pointer for the outbox's supplied transaction. */
async function readPlanWorkout(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  workoutId: string,
  cleanup: boolean,
) {
  const userId = ownerId(owner)
  const id = planUuidSchema.parse(workoutId)
  const plans = await tx.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM training_plans p
    JOIN planned_workouts w ON w.plan_id = p.id AND w.user_id = p.user_id
    WHERE w.id = ${id}::uuid AND p.user_id = ${userId}::uuid
    FOR UPDATE OF p
  `
  if (!plans.length) return null
  await reconcilePlanCompletion(tx, owner, plans[0].id)
  const plan = await tx.trainingPlan.findFirst({ where: ownedWhere(owner, { id: plans[0].id }) })
  if (!plan?.currentRevisionId) return null
  if (cleanup ? plan.status === 'ACTIVE' || !plan.remoteCleanupRequested : plan.status !== 'ACTIVE')
    return null
  const row = await tx.planRevisionWorkout.findFirst({
    where: ownedWhere(owner, {
      planId: plan.id,
      revisionId: plan.currentRevisionId,
      workoutId: id,
    }),
    include: { workout: true },
  })
  if (!row) return null
  if (row.workout.removedByPause && !cleanup) return null
  const pauseRemoval = cleanup && row.workout.removedByPause
  const scheduledDate = row.scheduledDate.toISOString().slice(0, 10)
  const unavailableReason = publicationUnavailableReason({
    localDate: scheduledDate,
    timeZone: row.timezone,
    completed: pauseRemoval ? workoutCompletionAt(row.workout) !== null : !!row.workout.completedAt,
    locked: !pauseRemoval && !!row.workout.lockedAt,
    cancelled: pauseRemoval || (!cleanup && row.cancelled),
    now: new Date(),
  })
  return approvedWorkoutSchema.parse({
    userId,
    localWorkoutId: row.workoutId,
    revisionId: plan.currentRevisionId,
    approved: true,
    cancelled: cleanup || row.cancelled,
    locked: unavailableReason !== null,
    workout: row.definition,
    schedule: { localDate: scheduledDate, timeZone: row.timezone },
  })
}

async function readPrePlanAssessmentWorkout(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  workoutId: string,
) {
  const userId = ownerId(owner)
  await tx.$queryRaw`SELECT id FROM goal_assessments WHERE user_id = ${userId}::uuid AND id = ${planUuidSchema.parse(workoutId)}::uuid FOR UPDATE`
  const assessment = await tx.goalAssessment.findFirst({
    where: {
      userId,
      id: planUuidSchema.parse(workoutId),
      status: { in: ['PENDING', 'NO_DATA', 'SKIPPED', 'CANCELED'] },
      OR: [
        { status: 'CANCELED' },
        { setup: { OR: [{ goalId: null }, { goal: { archived: false } }] } },
      ],
    },
  })
  if (!assessment) return null
  if (assessment.status === 'CANCELED' && !isAssessmentDeletionRequested(assessment.result))
    return null
  if (await assessmentDraftLimitConflict(tx, assessment)) return null
  const localDate = assessment.scheduledDate.toISOString().slice(0, 10)
  const unavailableReason = publicationUnavailableReason({
    localDate,
    timeZone: assessment.timezone,
    completed: false,
    locked: false,
    cancelled: assessment.status === 'SKIPPED' || assessment.status === 'CANCELED',
    now: new Date(),
  })
  return approvedWorkoutSchema.parse({
    userId,
    localWorkoutId: assessment.id,
    // The session identity is the immutable publication source version until a
    // real Plan exists. It is not persisted as a PlanRevision.
    revisionId: assessment.id,
    approved: true,
    cancelled: assessment.status === 'SKIPPED' || assessment.status === 'CANCELED',
    locked: unavailableReason !== null,
    workout: assessment.definition,
    schedule: { localDate, timeZone: assessment.timezone },
  })
}

export const readApprovedPlanWorkout: ApprovedWorkoutReader = async (tx, owner, id) =>
  (await readPlanWorkout(tx, owner, id, false)) ??
  (await readPrePlanAssessmentWorkout(tx, owner, id))
export const readTerminalCleanupWorkout: ApprovedWorkoutReader = (tx, owner, id) =>
  readPlanWorkout(tx, owner, id, true)

const publication = createIntervalsPublicationService(readApprovedPlanWorkout)

function asWorkout(payload: z.infer<typeof publicationPayloadSchema>) {
  return {
    ...scheduledPlanWorkoutSchema.parse({
      workoutId: payload.localWorkoutId,
      scheduledDate: payload.schedule.localDate,
      definition: payload.workout,
      cancelled: payload.cancelled,
    }),
    timezone: payload.schedule.timeZone,
  }
}

async function inspect(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  input: z.infer<typeof revisionPublicationSchema>,
): Promise<RevisionPublicationPreview> {
  const plan = await tx.trainingPlan.findFirst({ where: ownedWhere(owner, { id: input.planId }) })
  if (!plan) throw new OwnedResourceNotFoundError()
  assertActivePlan(plan)
  if (plan.currentRevisionId !== input.expectedRevisionId) throw new PlanConflictError()
  const rows = await tx.planRevisionWorkout.findMany({
    where: ownedWhere(owner, { planId: plan.id, revisionId: input.expectedRevisionId }),
    include: { workout: true },
    orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
  })
  const receipts = await tx.workoutPublication.findMany({
    where: ownedWhere(owner, {
      provider: 'INTERVALS' as const,
      localWorkoutId: { in: rows.map((row) => row.workoutId) },
    }),
  })
  const prior = new Map(receipts.map((receipt) => [receipt.localWorkoutId, receipt]))
  const now = new Date()
  const workouts: RevisionPublicationPreview['workouts'] = rows.map((row) => {
    const receipt = prior.get(row.workoutId)
    const unavailableReason = publicationUnavailableReason({
      localDate: row.scheduledDate.toISOString().slice(0, 10),
      timeZone: row.timezone,
      completed: !!row.workout.completedAt,
      locked: !!row.workout.lockedAt,
      cancelled: row.cancelled,
      now,
    })
    return {
      workoutId: row.workoutId,
      name: workoutDefinitionSchema.parse(row.definition).name,
      scheduledDate: row.scheduledDate.toISOString().slice(0, 10),
      cancelled: row.cancelled,
      status: receipt ? publicationStatusAt(receipt) : null,
      operation: receipt ? publicationSummarySchema.shape.operation.parse(receipt.operation) : null,
      fromEarlierRevision: !!receipt && receipt.approvedRevisionId !== input.expectedRevisionId,
      errorCode: receipt?.errorCode ?? null,
      unavailableReason,
    }
  })
  const changes: RevisionPublicationPreview['changes'] = []
  for (const row of rows) {
    const receipt = prior.get(row.workoutId)
    const matchingSupersededIntent =
      !!receipt &&
      isStalePublication(receipt) &&
      receipt.approvedRevisionId === input.expectedRevisionId &&
      !hasSettledSupersededIntent(receipt) &&
      receipt.payloadHash ===
        publicationPayloadHash(
          publicationPayloadSchema.parse({
            localWorkoutId: row.workoutId,
            revisionId: input.expectedRevisionId,
            approved: true,
            cancelled: row.cancelled,
            locked: false,
            workout: row.definition,
            schedule: {
              localDate: row.scheduledDate.toISOString().slice(0, 10),
              timeZone: row.timezone,
            },
          }),
        )
    const needsRecovery =
      !!receipt && !!(needsPublicationRecovery(receipt) || matchingSupersededIntent)
    const unavailableReason = publicationUnavailableReason({
      localDate: row.scheduledDate.toISOString().slice(0, 10),
      timeZone: row.timezone,
      completed: !!row.workout.completedAt,
      locked: !!row.workout.lockedAt,
      cancelled: row.cancelled,
      now,
    })
    const protectedWorkout = unavailableReason !== null
    // An earlier uncertain effect still needs reconciliation after the local
    // workout becomes protected. Dispatch rechecks protection before any write.
    if (protectedWorkout && !needsRecovery) continue
    if (row.cancelled && !receipt) continue
    const after = {
      ...scheduledPlanWorkoutSchema.parse({
        workoutId: row.workoutId,
        scheduledDate: row.scheduledDate.toISOString().slice(0, 10),
        definition: row.definition,
        cancelled: row.cancelled,
      }),
      timezone: row.timezone,
    }
    const baseline = receipt ? confirmedPublicationPayload(receipt) : null
    const before = baseline ? asWorkout(baseline) : null
    const baselineStatus = baseline
      ? ('confirmed' as const)
      : receipt
        ? ('unknown' as const)
        : ('not_published' as const)
    const same = JSON.stringify(before) === JSON.stringify(after)
    if (
      same &&
      receipt &&
      !receipt.pendingWrite &&
      !receipt.leaseToken &&
      receipt.status === 'SUCCESS'
    )
      continue
    const payload = publicationPayloadSchema.parse({
      localWorkoutId: row.workoutId,
      revisionId: input.expectedRevisionId,
      approved: true,
      cancelled: row.cancelled,
      locked: false,
      workout: row.definition,
      schedule: { localDate: after.scheduledDate, timeZone: row.timezone },
    })
    const operation = publicationOperation(payload, baseline, receipt ?? null)
    // Bind confirmation to the exact local outbox baseline, never a client-supplied diff.
    const reviewToken = createHash('sha256')
      .update(
        JSON.stringify({
          input,
          before,
          after,
          publishRevision: receipt?.publishRevision ?? 0,
          status: receipt?.status ?? null,
          protectedWorkout,
          baselineStatus,
          remoteStateUncertain: needsRecovery,
        }),
      )
      .digest('hex')
    changes.push({
      workoutId: row.workoutId,
      kind: !before
        ? baselineStatus === 'unknown'
          ? 'changed'
          : 'created'
        : !before.cancelled && row.cancelled
          ? 'canceled'
          : same
            ? 'unchanged'
            : 'changed',
      before,
      after,
      operation,
      reviewToken,
      expectedPublishRevision: receipt?.publishRevision ?? 0,
      status: receipt ? publicationStatusAt(receipt) : null,
      baselineStatus,
      remoteStateUncertain: needsRecovery,
      ...(receipt && needsRecovery
        ? { recovery: { publicationId: receipt.id, publishRevision: receipt.publishRevision } }
        : {}),
      ...(protectedWorkout ? { recoveryOnly: true as const } : {}),
    })
  }
  return { planId: plan.id, revisionId: input.expectedRevisionId, workouts, changes }
}

/** Local outbox comparison only. Opening a preview never contacts a provider. */
export async function previewRevisionPublication(owner: OwnerContext, input: unknown) {
  ownerId(owner)
  const parsed = revisionPublicationSchema.parse(input)
  return planTransaction((tx) => inspect(tx, owner, parsed))
}

/** Current provider outcomes for workouts in a saved revision, including terminal plans. */
export async function readRevisionPublicationHistory(owner: OwnerContext, input: unknown) {
  const userId = ownerId(owner)
  const parsed = revisionPublicationSchema.parse(input)
  const prisma = await getPrismaClient()
  const plan = await prisma.trainingPlan.findFirst({
    where: { id: parsed.planId, userId },
    select: { id: true },
  })
  if (!plan) throw new OwnedResourceNotFoundError()
  const revision = await prisma.planRevision.findFirst({
    where: { id: parsed.expectedRevisionId, planId: plan.id, userId },
    select: { id: true },
  })
  if (!revision) throw new OwnedResourceNotFoundError()
  const rows = await prisma.planRevisionWorkout.findMany({
    where: { userId, planId: plan.id, revisionId: revision.id },
    select: { workoutId: true, scheduledDate: true, definition: true },
  })
  const receipts = await prisma.workoutPublication.findMany({
    where: {
      userId,
      provider: 'INTERVALS',
      localWorkoutId: { in: rows.map((row) => row.workoutId) },
    },
  })
  const byId = new Map(receipts.map((receipt) => [receipt.localWorkoutId, receipt]))
  return rows.flatMap((row) => {
    const receipt = byId.get(row.workoutId)
    return receipt
      ? [
          {
            workoutId: row.workoutId,
            name: workoutDefinitionSchema.parse(row.definition).name,
            scheduledDate: row.scheduledDate.toISOString().slice(0, 10),
            status: publicationStatusAt(receipt),
            operation: receipt.operation,
          },
        ]
      : []
  })
}

/** An explicit per-workout confirmation queues and dispatches through RUN-41. */
export async function sendRevisionPublication(owner: OwnerContext, input: unknown) {
  ownerId(owner)
  const parsed = sendRevisionPublicationSchema.parse(input)
  const preview = await previewRevisionPublication(owner, {
    planId: parsed.planId,
    expectedRevisionId: parsed.expectedRevisionId,
  })
  const change = preview.changes.find((entry) => entry.workoutId === parsed.workoutId)
  if (!change || change.reviewToken !== parsed.reviewToken) throw new PlanConflictError()
  // Reconcile the previous intent first. RUN-41 checks the current revision and
  // never replays an obsolete prescription while resolving an uncertain receipt.
  if (change.recovery)
    return publication.dispatch(owner, {
      ...change.recovery,
      reconcileOnly: true,
      ...(parsed.paceConsent ? { paceConsent: parsed.paceConsent } : {}),
    })
  const receipt = await publication.queue(owner, {
    localWorkoutId: parsed.workoutId,
    expectedRevisionId: parsed.expectedRevisionId,
    expectedPublishRevision: change.expectedPublishRevision,
    expectedStatus: change.status,
  })
  if (receipt.status === 'RUNNING') throw new PublicationError('BUSY')
  return publication.dispatch(owner, {
    publicationId: receipt.id,
    publishRevision: receipt.publishRevision,
    ...(parsed.paceConsent ? { paceConsent: parsed.paceConsent } : {}),
  })
}

/** Preview the real assessment source without creating a plan or contacting Intervals.icu. */
export async function previewPrePlanAssessmentPublication(
  owner: OwnerContext,
  input: unknown,
): Promise<RevisionPublicationPreview> {
  const userId = ownerId(owner)
  const command = z.strictObject({ assessmentId: planUuidSchema }).parse(input)
  const prisma = await getPrismaClient()
  const assessment = await prisma.goalAssessment.findFirst({
    where: {
      userId,
      id: command.assessmentId,
      status: { in: ['PENDING', 'NO_DATA'] },
      setup: { OR: [{ goalId: null }, { goal: { archived: false } }] },
    },
  })
  if (!assessment) throw new OwnedResourceNotFoundError()
  const prior = await prisma.workoutPublication.findUnique({
    where: {
      userId_provider_localWorkoutId: {
        userId,
        provider: 'INTERVALS',
        localWorkoutId: assessment.id,
      },
    },
  })
  const scheduledDate = assessment.scheduledDate.toISOString().slice(0, 10)
  const unavailableReason = publicationUnavailableReason({
    localDate: scheduledDate,
    timeZone: assessment.timezone,
    completed: false,
    locked: false,
    cancelled: false,
    now: new Date(),
  })
  const definition = workoutDefinitionSchema.parse(assessment.definition)
  const after = {
    workoutId: assessment.id,
    scheduledDate,
    definition,
    cancelled: false,
    timezone: assessment.timezone,
  }
  const payload = publicationPayloadSchema.parse({
    localWorkoutId: assessment.id,
    revisionId: assessment.id,
    approved: true,
    cancelled: false,
    locked: false,
    workout: definition,
    schedule: { localDate: scheduledDate, timeZone: assessment.timezone },
  })
  const baseline = prior ? confirmedPublicationPayload(prior) : null
  const before = baseline ? asWorkout(baseline) : null
  const needsRecovery =
    !!prior &&
    !!(
      needsPublicationRecovery(prior) ||
      (isStalePublication(prior) && !hasSettledSupersededIntent(prior))
    )
  const same = JSON.stringify(before) === JSON.stringify(after)
  const status = prior ? publicationStatusAt(prior) : null
  const baselineStatus = baseline
    ? ('confirmed' as const)
    : prior
      ? ('unknown' as const)
      : ('not_published' as const)
  const operation = publicationOperation(payload, baseline, prior)
  const reviewToken = createHash('sha256')
    .update(
      JSON.stringify({
        assessmentId: assessment.id,
        before,
        after,
        publishRevision: prior?.publishRevision ?? 0,
        status,
        needsRecovery,
        unavailableReason,
      }),
    )
    .digest('hex')
  const changed =
    needsRecovery ||
    (!unavailableReason &&
      !(same && prior && !prior.pendingWrite && !prior.leaseToken && prior.status === 'SUCCESS'))
  return {
    planId: assessment.id,
    revisionId: assessment.id,
    workouts: [
      {
        workoutId: assessment.id,
        name: definition.name,
        scheduledDate,
        cancelled: false,
        status,
        operation: prior ? publicationSummarySchema.shape.operation.parse(prior.operation) : null,
        fromEarlierRevision: false,
        errorCode: prior?.errorCode ?? null,
        unavailableReason,
      },
    ],
    changes: changed
      ? [
          {
            workoutId: assessment.id,
            kind: !before && !prior ? 'created' : 'changed',
            before,
            after,
            operation,
            reviewToken,
            expectedPublishRevision: prior?.publishRevision ?? 0,
            status,
            baselineStatus,
            remoteStateUncertain: needsRecovery,
            ...(prior && needsRecovery
              ? { recovery: { publicationId: prior.id, publishRevision: prior.publishRevision } }
              : {}),
            ...(unavailableReason && needsRecovery ? { recoveryOnly: true as const } : {}),
          },
        ]
      : [],
  }
}

/** Require a fresh explicit review for the real assessment source. */
export async function sendPrePlanAssessmentPublication(owner: OwnerContext, input: unknown) {
  const command = sendRevisionPublicationSchema.parse(input)
  if (command.planId !== command.expectedRevisionId || command.planId !== command.workoutId)
    throw new PlanConflictError()
  const preview = await previewPrePlanAssessmentPublication(owner, { assessmentId: command.planId })
  const change = preview.changes[0]
  if (!change || change.reviewToken !== command.reviewToken) throw new PlanConflictError()
  if (change.recovery)
    return publication.dispatch(owner, {
      ...change.recovery,
      reconcileOnly: true,
    })
  const expectedPayloadHash = publicationPayloadHash(
    publicationPayloadSchema.parse({
      localWorkoutId: change.workoutId,
      revisionId: command.expectedRevisionId,
      approved: true,
      cancelled: false,
      locked: false,
      workout: change.after.definition,
      schedule: { localDate: change.after.scheduledDate, timeZone: change.after.timezone },
    }),
  )
  const receipt = await publication.queue(owner, {
    localWorkoutId: change.workoutId,
    expectedRevisionId: command.expectedRevisionId,
    expectedPublishRevision: change.expectedPublishRevision,
    expectedPayloadHash,
    expectedStatus: change.status,
  })
  if (receipt.status === 'RUNNING') throw new PublicationError('BUSY')
  return publication.dispatch(owner, {
    publicationId: receipt.id,
    publishRevision: receipt.publishRevision,
    ...(command.paceConsent ? { paceConsent: command.paceConsent } : {}),
  })
}

export async function cancelPrePlanAssessmentPublication(
  owner: OwnerContext,
  assessmentId: string,
) {
  const userId = ownerId(owner)
  const id = planUuidSchema.parse(assessmentId)
  const prisma = await getPrismaClient()
  const assessment = await prisma.goalAssessment.findFirst({
    where: { userId, id, status: { in: ['SKIPPED', 'CANCELED'] } },
  })
  if (!assessment) throw new OwnedResourceNotFoundError()
  if (assessment.status === 'CANCELED' && !isAssessmentDeletionRequested(assessment.result))
    throw new OwnedResourceNotFoundError()
  let prior = await prisma.workoutPublication.findUnique({
    where: {
      userId_provider_localWorkoutId: { userId, provider: 'INTERVALS', localWorkoutId: id },
    },
  })
  if (!prior) return null
  if (hasNoAssessmentPublicationEffect(prior)) return null
  if (needsPublicationRecovery(prior)) {
    const checked = await publication.dispatch(owner, {
      publicationId: prior.id,
      publishRevision: prior.publishRevision,
      reconcileOnly: true,
    })
    if (
      checked.status !== 'SUCCESS' &&
      !isStalePublication(checked) &&
      !(checked.status === 'FAILED' && checked.errorCode === 'RECOVERY_REQUIRED')
    )
      throw new PublicationError('RECOVERY_REQUIRED')
    prior = await prisma.workoutPublication.findUnique({ where: { id: prior.id } })
  }
  if (!prior) throw new PublicationError('RECOVERY_REQUIRED')
  if (prior.status === 'SUCCESS' && prior.operation === 'CANCEL') return null
  const receipt = await publication.queue(owner, {
    localWorkoutId: id,
    expectedRevisionId: id,
    expectedPublishRevision: prior.publishRevision,
  })
  const result = await publication.dispatch(owner, {
    publicationId: receipt.id,
    publishRevision: receipt.publishRevision,
  })
  if (result.status !== 'SUCCESS' || result.operation !== 'CANCEL')
    throw new PublicationError('RECOVERY_REQUIRED')
  return result
}
