import 'server-only'
import { planSnapshotSchema, skippedWorkoutIds } from '@/lib/plan-snapshot'

import { z } from 'zod'
import { planImportCommandSchema } from '@/lib/plan-import'
import { ownerId, ownedWhere, type OwnerContext } from '@/server/authorization/ownership'
import { approvePlanDraft } from '../revisions'
import { planTransaction, requireDraft, PlanConflictError, PlanStateError } from '../transaction'
import { previewPlanImport } from './import'
import { constraintsFromDraft } from '../content'
import { buildImportProposal } from './proposal'
import { exchangeRequestSchema } from '@/schemas/plan-exchange.v1'
import { calibrationProvenanceForApproval } from '../assessment/service'

const approvalSchema = planImportCommandSchema.extend({ approve: z.literal(true) })

/** Revalidate the original response and commit local approval in one serializable view. */
export async function approvePlanImport(owner: OwnerContext, command: unknown, text: string) {
  ownerId(owner)
  const { approve, ...input } = approvalSchema.parse(command)
  return planTransaction(async (tx) => {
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
    const goal = await tx.goal.findFirstOrThrow({
      where: ownedWhere(owner, { id: input.goalId, archived: false }),
      select: { updatedAt: true },
    })
    const base = draft.baseRevisionId
      ? await tx.planRevision.findFirstOrThrow({
          where: ownedWhere(owner, { id: draft.baseRevisionId, planId: draft.planId! }),
          include: { workouts: { include: { workout: true } } },
        })
      : null
    const { content } = buildImportProposal(
      (base?.workouts ?? []).map((row) => ({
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
        state: 'VALIDATED',
        validatedGoalUpdatedAt: goal.updatedAt,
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
        ...(base && planSnapshotSchema.safeParse(base.snapshot).data?.initialAssessment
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
