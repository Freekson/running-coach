import 'server-only'

import { ownedWhere, type OwnerContext } from '@/server/authorization/ownership'
import { getPrismaClient } from '@/server/db/client'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { constraintsFromDraft } from './content'
import type { PlansOverview } from '@/lib/plans-overview'

export async function getPlansOverview(owner: OwnerContext): Promise<PlansOverview> {
  const where = ownedWhere(owner, {})
  const prisma = await getPrismaClient()
  const [plans, drafts] = await Promise.all([
    prisma.trainingPlan.findMany({
      where,
      include: { goal: { select: { name: true, archived: true } }, currentRevision: true },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    }),
    prisma.planDraft.findMany({
      where: ownedWhere(owner, { state: { not: 'APPROVED' } }),
      include: {
        goal: { select: { name: true, archived: true } },
        plan: { select: { currentRevisionId: true } },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    }),
  ])
  const seen = new Set<string>()
  return {
    plans: plans.map((plan) => {
      const snapshot = planSnapshotSchema.safeParse(plan.currentRevision?.snapshot)
      return {
        id: plan.id,
        goalId: plan.goalId,
        goalName: plan.goal.name,
        archived: plan.goal.archived,
        revisionNumber: plan.currentRevision?.revisionNumber ?? null,
        detailWindow: snapshot.success ? snapshot.data.detailWindow : null,
      }
    }),
    drafts: drafts.map((draft) => {
      const key = `${draft.goalId}:${draft.planId ?? 'initial'}:${draft.baseRevisionId ?? ''}`
      const resumable =
        !draft.goal.archived &&
        !seen.has(key) &&
        (!draft.planId || draft.baseRevisionId === draft.plan?.currentRevisionId)
      seen.add(key)
      return {
        id: draft.id,
        goalId: draft.goalId,
        goalName: draft.goal.name,
        planId: draft.planId,
        state: draft.state,
        resumable,
        recoveryJson: JSON.stringify(
          {
            id: draft.id,
            goalId: draft.goalId,
            planId: draft.planId,
            baseRevisionId: draft.baseRevisionId,
            state: draft.state,
            version: draft.version,
            constraints: constraintsFromDraft(draft),
            content: draft.content,
          },
          null,
          2,
        ),
      }
    }),
  }
}
