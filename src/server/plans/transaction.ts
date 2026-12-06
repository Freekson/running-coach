import 'server-only'

import { Prisma } from '@prisma/client'
import { getPrismaClient } from '@/server/db/client'
import {
  ownedIdWhere,
  type OwnerContext,
  OwnedResourceNotFoundError,
} from '@/server/authorization/ownership'

export class PlanConflictError extends Error {
  constructor(message = 'Plan or draft changed; reload before continuing') {
    super(message)
  }
}

export class RefreshGoalConflictError extends PlanConflictError {
  constructor() {
    super(
      'The goal date changed since this plan was approved. Create a new training plan for the updated goal; your saved versions are preserved.',
    )
  }
}

export class RefreshWindowError extends Error {
  constructor(startDate: string, endDate: string) {
    super(
      `Choose a future 14–28 day window within the approved macro period (${startDate} to ${endDate}), or create a new training plan to use different dates. No new request was issued; your previous request and saved versions are preserved.`,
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

export function assertActivePlan(plan: { status: string }) {
  if (plan.status !== 'ACTIVE') throw new TerminalPlanError()
}

export class ExistingApprovedPlanError extends Error {
  constructor() {
    super(
      'This goal already has an approved plan. View or update it in Plans, or explicitly choose to create another plan.',
    )
  }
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
    assertActivePlan(plan)
  }
  return draft
}

export function requireDraftVersion(draft: { version: number; state: string }, expected: number) {
  if (draft.version !== expected) throw new PlanConflictError()
  if (draft.state === 'APPROVED') throw new PlanStateError()
}
