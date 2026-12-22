import 'server-only'
import type { Prisma } from '@prisma/client'
import { ownedWhere, ownerId, type OwnerContext } from '@/server/authorization/ownership'

/** Attach only the current, still-unassigned assessment setup to this owner's draft. */
export async function bindAssessmentSetup(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  goalId: string | null,
  draftId: string,
) {
  const setup = await tx.planSetup.findFirst({
    where: ownedWhere(owner, {
      goalId,
      purpose: goalId === null ? ('RUNNING_FITNESS' as const) : ('GOAL' as const),
      OR: [{ draftId: null }, { draftId }],
      assessments: {
        some: { status: { in: ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN', 'SKIPPED'] } },
      },
    }),
    orderBy: { createdAt: 'desc' },
    select: { id: true, draftId: true },
  })
  if (setup && !setup.draftId)
    await tx.planSetup.update({
      where: { userId_id: { userId: ownerId(owner), id: setup.id } },
      data: { draftId },
    })
}
