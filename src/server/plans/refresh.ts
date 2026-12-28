import 'server-only'
import { reconcileOwnerPlanCompletions } from './automatic-completion'

import type { ApprovedPlanChoice } from '@/lib/plan-refresh'
import { ownedWhere, type OwnerContext } from '@/server/authorization/ownership'
import { getPrismaClient } from '@/server/db/client'
import { refreshablePlanStatus } from './transaction'

export async function listApprovedPlans(owner: OwnerContext): Promise<ApprovedPlanChoice[]> {
  const where = ownedWhere(owner, {
    status: refreshablePlanStatus,
    currentRevisionId: { not: null },
    OR: [{ goalId: null }, { goal: { archived: false } }],
  })
  await reconcileOwnerPlanCompletions(owner)
  const prisma = await getPrismaClient()
  const plans = await prisma.trainingPlan.findMany({
    where,
    include: { currentRevision: true, goal: { select: { name: true } } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
  })
  return plans.flatMap((plan) =>
    plan.currentRevision
      ? [
          {
            id: plan.id,
            goalId: plan.goalId,
            goalName: plan.name ?? plan.goal?.name ?? 'Running fitness',
            revisionId: plan.currentRevision.id,
            revisionNumber: plan.currentRevision.revisionNumber,
            ...(plan.status === 'PAUSED'
              ? { paused: true, pauseCleanupPending: !plan.remoteCleanupFinishedAt }
              : {}),
          },
        ]
      : [],
  )
}

export async function getActiveTrainingPlan(owner: OwnerContext) {
  await reconcileOwnerPlanCompletions(owner)
  const prisma = await getPrismaClient()
  return prisma.trainingPlan.findFirst({
    where: ownedWhere(owner, {
      OR: [
        { status: refreshablePlanStatus },
        {
          status: 'CANCELED' as const,
          remoteCleanupRequested: true,
          remoteCleanupFinishedAt: null,
        },
      ],
    }),
    select: { id: true, status: true },
  })
}
