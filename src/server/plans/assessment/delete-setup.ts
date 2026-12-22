import 'server-only'
import { deleteAssessmentSchema } from '@/lib/plan-lifecycle'
import {
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { cancelPrePlanAssessmentPublication } from '../publication'
import { planTransaction, PlanConflictError, PlanStateError } from '../transaction'
import { hasNoAssessmentPublicationEffect } from './skipped-publication'
import { isAssessmentDeletionRequested } from './deletion-state'

/** Remove an unfinished setup only after its published assessment has been removed. */
export async function deleteAssessmentSetup(owner: OwnerContext, input: unknown) {
  const userId = ownerId(owner)
  const { assessmentId, draftId: requestedDraftId } = deleteAssessmentSchema.parse(input)
  await planTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM goal_assessments WHERE user_id = ${userId}::uuid AND id = ${assessmentId}::uuid FOR UPDATE`
    const assessment = await tx.goalAssessment.findFirst({
      where: { id: assessmentId, userId },
      include: {
        plan: { select: { id: true } },
        setup: { select: { draftId: true, goalId: true } },
      },
    })
    if (!assessment) throw new OwnedResourceNotFoundError()
    if (assessment.plan)
      throw new PlanStateError('This plan has already started. Cancel it instead.')
    if (assessment.status === 'CANCELED' && isAssessmentDeletionRequested(assessment.result)) return
    if (!['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'].includes(assessment.status))
      throw new PlanStateError('This assessment can no longer be deleted.')
    if (
      assessment.setup.draftId &&
      requestedDraftId &&
      assessment.setup.draftId !== requestedDraftId
    )
      throw new PlanConflictError()
    const draftId = assessment.setup.draftId ?? requestedDraftId
    if (draftId) {
      const draft = await tx.planDraft.findFirst({
        where: { id: draftId, userId, goalId: assessment.setup.goalId },
      })
      if (!draft || draft.state === 'APPROVED' || draft.planId || draft.baseRevisionId)
        throw new PlanConflictError()
      const otherSetup = await tx.planSetup.findFirst({
        where: { userId, draftId: draft.id, id: { not: assessment.setupId } },
        select: { id: true },
      })
      if (otherSetup) throw new PlanStateError('This draft is used by another plan setup.')
      if (!assessment.setup.draftId)
        await tx.planSetup.update({
          where: { userId_id: { userId, id: assessment.setupId } },
          data: { draftId },
        })
    }
    const result =
      assessment.result &&
      typeof assessment.result === 'object' &&
      !Array.isArray(assessment.result)
        ? assessment.result
        : {}
    await tx.goalAssessment.update({
      where: { userId_id: { userId, id: assessmentId } },
      data: { status: 'CANCELED', result: { ...result, deletionRequested: true } },
    })
  })

  try {
    await cancelPrePlanAssessmentPublication(owner, assessmentId)
  } catch {
    throw new PlanStateError(
      'The workout could not be removed from Intervals.icu. Retry deleting the plan.',
    )
  }

  return planTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM goal_assessments WHERE user_id = ${userId}::uuid AND id = ${assessmentId}::uuid FOR UPDATE`
    const assessment = await tx.goalAssessment.findFirst({
      where: { id: assessmentId, userId },
      include: { plan: { select: { id: true } }, setup: { select: { draftId: true } } },
    })
    if (
      !assessment ||
      assessment.plan ||
      assessment.status !== 'CANCELED' ||
      !isAssessmentDeletionRequested(assessment.result)
    )
      throw new PlanConflictError()
    const receipt = await tx.workoutPublication.findUnique({
      where: {
        userId_provider_localWorkoutId: {
          userId,
          provider: 'INTERVALS',
          localWorkoutId: assessmentId,
        },
      },
    })
    if (
      receipt &&
      !(
        receipt.status === 'SUCCESS' &&
        receipt.operation === 'CANCEL' &&
        !receipt.pendingWrite &&
        !receipt.leaseToken
      ) &&
      !hasNoAssessmentPublicationEffect(receipt)
    )
      throw new PlanStateError(
        'The workout could not be removed from Intervals.icu. Retry deleting the plan.',
      )
    const draftId = assessment.setup.draftId
    if (draftId) {
      const draft = await tx.planDraft.findFirst({ where: { userId, id: draftId } })
      if (!draft || draft.state === 'APPROVED' || draft.planId) throw new PlanConflictError()
      const otherSetup = await tx.planSetup.findFirst({
        where: { userId, draftId, id: { not: assessment.setupId } },
        select: { id: true },
      })
      if (otherSetup) throw new PlanConflictError()
    }
    await tx.goalAssessment.delete({ where: { userId_id: { userId, id: assessmentId } } })
    if (draftId) {
      await tx.planSetup.update({
        where: { userId_id: { userId, id: assessment.setupId } },
        data: { draftId: null },
      })
      await tx.planDraft.delete({ where: { userId_id: { userId, id: draftId } } })
    }
    return { draftId }
  })
}
