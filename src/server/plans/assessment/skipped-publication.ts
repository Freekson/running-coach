import 'server-only'
import type { Prisma, WorkoutPublication } from '@prisma/client'
import { ownerId, type OwnerContext } from '@/server/authorization/ownership'
import { PlanStateError } from '../transaction'

export class AssessmentCancellationPendingError extends PlanStateError {
  constructor() {
    super(
      'The assessment cancellation is not confirmed. Return to the assessment and retry before creating a plan.',
    )
  }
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
  goalId: string,
) {
  const userId = ownerId(owner)
  const assessment = await tx.goalAssessment.findFirst({
    where: { userId, goalId, status: 'SKIPPED' },
    select: { id: true, status: true },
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
    !(receipt.status === 'CANCELLED' && !receipt.pendingWrite && !receipt.leaseToken) &&
    !hasNoAssessmentPublicationEffect(receipt)
  ) {
    throw new AssessmentCancellationPendingError()
  }
}
