import 'server-only'
import type { Prisma } from '@prisma/client'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { exchangeRequestSchema } from '@/schemas/plan-exchange.v1'
import { ownedWhere, type OwnerContext } from '@/server/authorization/ownership'

/** Resolve old approved plans from their issued initial request without changing revisions. */
export async function resolvePrePlanAssessmentId(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  input: { planId: string; goalId: string | null; snapshot: unknown; linkedId: string | null },
) {
  const snapshotId = planSnapshotSchema.safeParse(input.snapshot).data?.prePlanAssessmentId
  if (snapshotId || input.linkedId) return snapshotId ?? input.linkedId
  // Fitness plans have no legacy goal-scoped assessment to infer.
  if (!input.goalId) return null
  const first = await tx.planRevision.findFirst({
    where: ownedWhere(owner, { planId: input.planId, goalId: input.goalId, revisionNumber: 1 }),
    select: { sourceDraftId: true, approvedAt: true },
  })
  if (!first?.sourceDraftId) return null
  const issued = await tx.planExchangeRequest.findFirst({
    where: ownedWhere(owner, { draftId: first.sourceDraftId, goalId: input.goalId }),
    orderBy: { issuanceSequence: 'desc' },
    select: { snapshot: true },
  })
  const request = exchangeRequestSchema.safeParse(issued?.snapshot)
  if (
    !request.success ||
    request.data.mode !== 'initial' ||
    !request.data.trainingContext.prePlanAssessment
  )
    return null
  const assessment = await tx.goalAssessment.findFirst({
    where: ownedWhere(owner, {
      setup: { goalId: input.goalId },
      status: 'PLAN_CREATED',
      createdAt: { lte: first.approvedAt },
    }),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  })
  return assessment?.id ?? null
}
