import 'server-only'
import type { Prisma } from '@prisma/client'
import { ownerId, type OwnerContext } from '@/server/authorization/ownership'
import { PlanStateError } from '../transaction'

export function isAssessmentDeletionRequested(result: unknown): boolean {
  return (
    !!result &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    'deletionRequested' in result &&
    result.deletionRequested === true
  )
}

export async function assertNoPendingAssessmentDeletion(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
) {
  const pending = await tx.goalAssessment.findFirst({
    where: {
      userId: ownerId(owner),
      status: 'CANCELED',
      result: { path: ['deletionRequested'], equals: true },
    },
    select: { status: true, result: true },
  })
  if (pending?.status === 'CANCELED' && isAssessmentDeletionRequested(pending.result))
    throw new PlanStateError('Finish deleting your previous plan before creating a new plan.')
}
