import 'server-only'
import type { Prisma, WorkoutPublication } from '@prisma/client'
import { ownerId, type OwnerContext } from '@/server/authorization/ownership'
import { PlanStateError } from '../transaction'
import { assertNoPendingAssessmentDeletion } from './deletion-state'
import { isCurrentPrePlanObservation, readPrePlanObservation } from './preplan-observation'

export class AssessmentCancellationPendingError extends PlanStateError {
  constructor() {
    super(
      'The assessment cancellation is not confirmed. Return to the assessment and retry before creating a plan.',
    )
  }
}

export class AssessmentPendingError extends PlanStateError {
  constructor() {
    super('Complete your easy assessment and record its result before creating a training plan.')
  }
}

/** Insufficient evidence requires a recorded assessment or an explicit skip. */
export async function assertRequiredAssessment(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  goalId: string | null,
  recommendation: string | undefined,
  draftId: string,
) {
  const assessment = await tx.goalAssessment.findFirst({
    where: {
      userId: ownerId(owner),
      setup: { goalId, draftId },
      status: { in: ['READY_TO_PLAN', 'SKIPPED'] },
    },
    select: { status: true, activityId: true, timezone: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  if (!assessment && recommendation !== 'optional_easy_session') return
  if (assessment?.status === 'SKIPPED') return
  if (!assessment?.activityId) throw new AssessmentPendingError()
  const observation = await readPrePlanObservation(tx, owner, assessment.activityId)
  if (
    !observation ||
    (recommendation === 'optional_easy_session' &&
      !isCurrentPrePlanObservation(observation, assessment.timezone))
  )
    throw new AssessmentPendingError()
}

/** Initial planning must not proceed while a chosen assessment remains unresolved. */
export async function assertAssessmentResolved(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  goalId: string | null,
) {
  await assertNoPendingAssessmentDeletion(tx, owner)
  const userId = ownerId(owner)
  if (goalId)
    await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${userId}::uuid AND id = ${goalId}::uuid FOR UPDATE`
  else await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`
  const assessment = await tx.goalAssessment.findFirst({
    where: { userId, status: { in: ['PENDING', 'NO_DATA', 'RECORDED'] } },
    select: { id: true },
  })
  if (assessment) throw new AssessmentPendingError()
}

/** Only the first, fully settled failed attempt proves that no earlier write exists. */
export function hasNoAssessmentPublicationEffect(
  receipt: Pick<
    WorkoutPublication,
    | 'status'
    | 'attemptCount'
    | 'remoteEventId'
    | 'lastConfirmedPayload'
    | 'pendingWrite'
    | 'leaseToken'
  >,
) {
  return (
    receipt.status === 'FAILED' &&
    receipt.attemptCount === 1 &&
    receipt.remoteEventId === null &&
    receipt.lastConfirmedPayload === null &&
    receipt.pendingWrite === null &&
    receipt.leaseToken === null
  )
}

/** A skipped assessment cannot be used for initial planning until its remote effect is settled. */
export async function assertSkippedAssessmentPublicationSettled(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  goalId: string | null,
) {
  const userId = ownerId(owner)
  const assessment = await tx.goalAssessment.findFirst({
    where: {
      userId,
      setup: { goalId, OR: [{ draftId: null }, { draft: { state: { not: 'APPROVED' } } }] },
    },
    select: { id: true, status: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  if (assessment?.status !== 'SKIPPED') return
  const receipt = await tx.workoutPublication.findUnique({
    where: {
      userId_provider_localWorkoutId: {
        userId,
        provider: 'INTERVALS',
        localWorkoutId: assessment.id,
      },
    },
  })
  if (
    receipt &&
    !(
      receipt.status === 'SUCCESS' &&
      receipt.operation === 'CANCEL' &&
      !receipt.pendingWrite &&
      !receipt.leaseToken
    ) &&
    !hasNoAssessmentPublicationEffect(receipt)
  ) {
    throw new AssessmentCancellationPendingError()
  }
}
