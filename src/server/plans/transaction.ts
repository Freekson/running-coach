import 'server-only'

import { Prisma, type PlanStatus } from '@prisma/client'
import { getPrismaClient } from '@/server/db/client'
import {
  ownedIdWhere,
  ownedWhere,
  type OwnerContext,
  OwnedResourceNotFoundError,
} from '@/server/authorization/ownership'

export type PlanConflictReason =
  | 'request'
  | 'schema'
  | 'draft'
  | 'revision'
  | 'goal'
  | 'constraints'
  | 'assessment'
  | 'completion'
  | 'window'
  | 'calibration'
  | 'transaction'

export class PlanConflictError extends Error {
  constructor(
    message = 'Plan or draft changed; reload before continuing',
    public readonly reason: PlanConflictReason = 'transaction',
  ) {
    super(message)
    this.name = 'PlanConflictError'
  }
}

export class RefreshWindowError extends Error {
  constructor(startDate: string, endDate: string) {
    super(
      `Choose a future 14–28 day window on or after the Plan start (${startDate}); the requested window ending ${endDate} is invalid. No new request was issued; your previous request and saved versions are preserved.`,
    )
  }
}

export class PlanStateError extends Error {
  constructor(message = 'This operation is not allowed in the current draft state') {
    super(message)
  }
}

export class TerminalPlanError extends PlanStateError {
  constructor() {
    super('This plan has ended. View it in Past plans or create a new plan for your goal.')
  }
}

export class PlanPauseCleanupPendingError extends PlanStateError {
  constructor() {
    super('Finish removing the paused workouts in Plans before resuming.')
  }
}

export function assertActivePlan(plan: { status: string }) {
  if (plan.status === 'PAUSED') throw new PlanStateError('This plan is paused.')
  if (plan.status !== 'ACTIVE') throw new TerminalPlanError()
}

export const refreshablePlanStatus: { in: PlanStatus[] } = { in: ['ACTIVE', 'PAUSED'] }

export function assertRefreshablePlan(plan: { status: string }) {
  if (plan.status !== 'PAUSED') assertActivePlan(plan)
}

export class ExistingApprovedPlanError extends Error {
  constructor(cleanupPending = false) {
    super(
      cleanupPending
        ? 'Finish canceling your previous plan before creating another plan.'
        : 'You already have an active plan. Finish it before creating another plan.',
    )
  }
}

export async function assertNoActivePlan(tx: Prisma.TransactionClient, owner: OwnerContext) {
  const existing = await tx.trainingPlan.findFirst({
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
  if (existing) throw new ExistingApprovedPlanError(existing.status === 'CANCELED')
}

export async function planTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) {
  const prisma = await getPrismaClient()
  // Only aborted DB work is retried. Every retry rechecks the caller's versions;
  // a committed concurrent edit still produces a conflict, never an overwrite.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      })
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error
      const rawTransactionConflict =
        error.code === 'P2010' && (error.meta?.code === '40001' || error.meta?.code === '40P01')
      if (error.code !== 'P2034' && !rawTransactionConflict) throw error
      if (attempt === 2) throw new PlanConflictError()
    }
  }
  throw new PlanConflictError()
}

export async function requireDraft(tx: Prisma.TransactionClient, owner: OwnerContext, id: string) {
  const draft = await tx.planDraft.findFirst({ where: ownedIdWhere(owner, id) })
  if (!draft) throw new OwnedResourceNotFoundError()
  if (draft.planId) {
    const plan = await tx.trainingPlan.findFirst({ where: ownedIdWhere(owner, draft.planId) })
    if (!plan) throw new OwnedResourceNotFoundError()
    assertRefreshablePlan(plan)
  }
  return draft
}

export function requireDraftVersion(draft: { version: number; state: string }, expected: number) {
  if (draft.version !== expected) throw new PlanConflictError()
  if (draft.state === 'APPROVED') throw new PlanStateError()
}
