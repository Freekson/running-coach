import 'server-only'
import { createHash } from 'node:crypto'
import { skippedWorkoutIds } from '@/lib/plan-snapshot'

import { z } from 'zod'
import { planNameSchema } from '@/lib/plan-name'
import { planImportCommandSchema } from '@/lib/plan-import'
import { ownerId, ownedWhere, type OwnerContext } from '@/server/authorization/ownership'
import { approvePlanDraft } from '../revisions'
import { planTransaction, requireDraft, PlanConflictError, PlanStateError } from '../transaction'
import { previewPlanImport } from './import'
import { constraintsFromDraft } from '../content'
import { buildImportProposal } from './proposal'
import { exchangeRequestSchema, EXCHANGE_LIMITS } from '@/schemas/plan-exchange.v1'
import { calibrationProvenanceForApproval } from '../assessment/service'
import { latestInitialAssessment } from './current'

const approvalSchema = planImportCommandSchema.extend({ approve: z.literal(true) })
const receiptSchema = planImportCommandSchema.pick({ goalId: true, draftId: true, requestId: true })

function receiptHash(requestId: string, text: string) {
  return createHash('sha256')
    .update(JSON.stringify([requestId, text]))
    .digest('hex')
}

/** A receipt identifies a committed approval, never a new approval or a changed response. */
export async function findPlanApprovalReceipt(
  tx: import('@prisma/client').Prisma.TransactionClient,
  owner: OwnerContext,
  input: { goalId: string | null; draftId: string; requestId: string },
  text: string,
) {
  if (Buffer.byteLength(text, 'utf8') > EXCHANGE_LIMITS.responseBytes) return null
  const draft = await tx.planDraft.findFirst({
    where: ownedWhere(owner, { id: input.draftId, goalId: input.goalId, state: 'APPROVED' }),
    select: {
      approvalReceiptHash: true,
      approvedRevision: { select: { id: true, planId: true, revisionNumber: true } },
    },
  })
  if (!draft?.approvedRevision || draft.approvalReceiptHash !== receiptHash(input.requestId, text))
    return null
  return {
    approved: true as const,
    planId: draft.approvedRevision.planId,
    revisionId: draft.approvedRevision.id,
    revisionNumber: draft.approvedRevision.revisionNumber,
  }
}

export async function recoverPlanApproval(owner: OwnerContext, command: unknown, text: string) {
  ownerId(owner)
  const input = receiptSchema.parse(command)
  return planTransaction((tx) => findPlanApprovalReceipt(tx, owner, input, text))
}

/** Revalidate the original response and commit local approval in one serializable view. */
export async function approvePlanImport(
  owner: OwnerContext,
  command: unknown,
  text: string,
  rawPlanName?: unknown,
) {
  ownerId(owner)
  const initialPlanName = rawPlanName === undefined ? undefined : planNameSchema.parse(rawPlanName)
  const { approve, ...input } = approvalSchema.parse(command)
  return planTransaction(async (tx) => {
    const receipt = await findPlanApprovalReceipt(tx, owner, input, text)
    if (receipt) return receipt
    const result = await previewPlanImport(owner, input, text, tx)
    if (!result.valid) return { approved: false as const, validation: result }
    const { response, review } = result.preview
    if (!review.readyForExplicitApproval) return { approved: false as const, validation: result }
    const issued = await tx.planExchangeRequest.findFirst({
      where: ownedWhere(owner, {
        id: input.requestId,
        draftId: input.draftId,
        goalId: input.goalId,
      }),
    })
    if (!issued) throw new PlanStateError()
    const request = exchangeRequestSchema.parse(issued.snapshot)
    if (request.schemaVersion === 1)
      throw new PlanStateError(
        'Prepare a new version 2 request in this draft before approval. Your legacy response remains available for recovery.',
      )
    const draft = await requireDraft(tx, owner, input.draftId)
    if (response.mode === 'initial' && (draft.planId || draft.baseRevisionId))
      throw new PlanConflictError()
    if (response.mode === 'refresh' && (!draft.planId || !draft.baseRevisionId))
      throw new PlanStateError()
    const goal = input.goalId
      ? await tx.goal.findFirstOrThrow({
          where: ownedWhere(owner, { id: input.goalId, archived: false }),
          select: { updatedAt: true },
        })
      : null
    const base = draft.baseRevisionId
      ? await tx.planRevision.findFirstOrThrow({
          where: ownedWhere(owner, { id: draft.baseRevisionId, planId: draft.planId! }),
          include: { workouts: { include: { workout: true } } },
        })
      : null
    const assessment =
      request.mode === 'initial' && request.trainingContext.prePlanAssessment
        ? await latestInitialAssessment(tx, owner, draft.goalId, draft.id)
        : null
    if (
      request.mode === 'initial' &&
      request.trainingContext.prePlanAssessment &&
      (!assessment || assessment.status === 'SKIPPED')
    )
      throw new PlanConflictError()
    const { content } = buildImportProposal(
      (base?.workouts ?? [])
        .filter((row) => !row.workout.removedByPause)
        .map((row) => ({
          ...row,
          ...(base && skippedWorkoutIds(base.snapshot).includes(row.workoutId)
            ? { skipped: true }
            : {}),
        })),
      response,
      constraintsFromDraft(draft),
      new Date(),
      base ? z.object({ macroPlan: z.unknown() }).parse(base.snapshot).macroPlan : undefined,
      null,
    )
    const validated = await tx.planDraft.update({
      where: { id: draft.id, userId: owner.userId, version: result.preview.draftVersion },
      data: {
        content,
        approvalReceiptHash: receiptHash(input.requestId, text),
        state: 'VALIDATED',
        validatedGoalUpdatedAt: goal?.updatedAt ?? null,
        version: { increment: 1 },
      },
    })
    const revision = await approvePlanDraft(
      owner,
      {
        draftId: draft.id,
        expectedVersion: validated.version,
        expectedRevisionId: draft.baseRevisionId,
        approve,
      },
      tx,
      {
        ...(initialPlanName !== undefined ? { initialPlanName } : {}),
        ...(assessment ? { prePlanAssessmentId: assessment.id } : {}),
        ...(request.mode === 'initial' && request.assessmentChoice
          ? {
              initialAssessment: {
                policyVersion: 'initial-assessment-v1',
                selection: request.assessmentChoice,
                ...(request.initialAssessment
                  ? { workoutId: request.initialAssessment.workoutId }
                  : {}),
              },
            }
          : {}),
        ...(base
          ? { calibration: await calibrationProvenanceForApproval(tx, owner, base.planId) }
          : {}),
      },
    )
    return {
      approved: true as const,
      planId: revision.planId,
      revisionId: revision.id,
      revisionNumber: revision.revisionNumber,
    }
  })
}
