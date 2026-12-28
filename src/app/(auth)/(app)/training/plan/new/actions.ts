'use server'

import { z } from 'zod'
import { openExportSchema } from '@/lib/plan-export'
import { revalidatePath } from 'next/cache'
import { AccountUnavailableError, getCurrentUser } from '@/server/auth/current-user'
import {
  getOwnerContext,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { approvePlanImport, recoverPlanApproval } from '@/server/plans/exchange/approve'
import { openPlanExport } from '@/server/plans/exchange/export'
import { readPlanDraftResume } from '@/server/plans/exchange/resume'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import {
  PlanConflictError,
  PlanStateError,
  PlanPauseCleanupPendingError,
  TerminalPlanError,
  ExistingApprovedPlanError,
} from '@/server/plans/transaction'
import { openRefreshSchema } from '@/lib/plan-refresh'
import {
  previewRevisionPublication,
  sendRevisionPublication,
  previewPrePlanAssessmentPublication,
  sendPrePlanAssessmentPublication,
  cancelPrePlanAssessmentPublication,
} from '@/server/plans/publication'
import {
  PrePlanAssessmentConflictError,
  skipPrePlanAssessmentForGoal,
} from '@/server/plans/assessment/preplan'
import { PublicationError } from '@/server/intervals/publication-contract'
import { IntervalsWorkoutMappingError } from '@/server/intervals/workout-mapping'
import { GoalFeasibilityError } from '@/server/goals/feasibility'
import { IntervalsPaceConsentRequiredError } from '@/server/intervals/pace-consent'
import {
  AssessmentCancellationPendingError,
  AssessmentPendingError,
} from '@/server/plans/assessment/skipped-publication'

async function run<T>(
  operation: (owner: OwnerContext) => Promise<T>,
  fallback = 'The plan could not be saved. Your draft is preserved. Please try again.',
) {
  try {
    const user = await getCurrentUser()
    if (!user) return { success: false as const, error: 'Sign in to create a plan.' }
    return { success: true as const, value: await operation(getOwnerContext(user)) }
  } catch (error) {
    if (error instanceof IntervalsPaceConsentRequiredError)
      return { success: false as const, error: error.message, paceConfirmation: error.confirmation }
    if (error instanceof TerminalPlanError || error instanceof PlanPauseCleanupPendingError)
      return { success: false as const, error: error.message }
    if (error instanceof GoalFeasibilityError)
      return { success: false as const, error: error.message }
    if (error instanceof AccountUnavailableError)
      return { success: false as const, error: 'This account is unavailable.' }
    if (error instanceof OwnedResourceNotFoundError)
      return { success: false as const, error: 'Goal or draft not found.' }
    if (error instanceof PrePlanAssessmentConflictError)
      return {
        success: false as const,
        error: 'The assessment changed. Open the assessment to review its current status.',
      }
    if (error instanceof ExistingApprovedPlanError)
      return { success: false as const, error: error.message }
    if (
      error instanceof AssessmentCancellationPendingError ||
      error instanceof AssessmentPendingError
    )
      return { success: false as const, error: error.message }
    if (error instanceof PlanConflictError || error instanceof PlanStateError)
      return {
        success: false as const,
        error:
          'The saved plan changed while this operation was in progress. Return to the plan setup and export a new request if needed. Your approved plans are preserved.',
      }
    if (error instanceof PublicationError)
      return {
        success: false as const,
        error: `Publication was not confirmed (${error.code.replaceAll('_', ' ')}). Review the current changes before retrying. An uncertain earlier publication must be reconciled before replacing it. Your saved local version is preserved.`,
      }
    if (error instanceof IntervalsWorkoutMappingError)
      return {
        success: false as const,
        error: `This workout cannot be published to Intervals.icu. ${error.issues.map((issue) => issue.message).join(' ')} Your saved local version is preserved. Update and save a compatible workout before publishing again.`,
      }
    if (error instanceof z.ZodError)
      return {
        success: false as const,
        error: 'Check the response and explicitly confirm local approval.',
      }
    return {
      success: false as const,
      error: fallback,
    }
  }
}

export async function skipAssessmentAndOpenDraftAction(input: unknown) {
  return run(async (owner) => {
    const { createNewPlan, ...selection } = openExportSchema
      .extend({ createNewPlan: z.boolean().optional() })
      .parse(input)
    if (!selection.goalId) throw new PlanStateError('Complete the assessment before continuing.')
    const assessment = await skipPrePlanAssessmentForGoal(
      owner,
      selection.goalId,
      selection.browserTimezone,
    )
    try {
      await cancelPrePlanAssessmentPublication(owner, assessment.id)
    } catch {
      throw new AssessmentCancellationPendingError()
    }
    revalidatePath('/calendar')
    return openPlanExport(owner, selection, { initialOnly: true, preventDuplicate: !createNewPlan })
  }, 'The training schedule could not be opened. Your work is preserved. Please try again.')
}

export async function openWizardDraftAction(input: unknown) {
  return run(async (owner) => {
    const { createNewPlan, draftId, ...selection } = openExportSchema
      .extend({
        createNewPlan: z.boolean().optional(),
        draftId: planUuidSchema.optional(),
      })
      .parse(input)
    if (draftId)
      return (
        await readPlanDraftResume(owner, {
          draftId,
          goalId: selection.goalId,
          planId: null,
          expectedRevisionId: null,
        })
      ).setup
    return openPlanExport(owner, selection, { initialOnly: true, preventDuplicate: !createNewPlan })
  })
}

export async function openRefreshDraftAction(input: unknown) {
  return run(async (owner) => {
    const { goalId, planId, expectedRevisionId, draftId } = openRefreshSchema
      .extend({ draftId: planUuidSchema.optional() })
      .parse(input)
    if (draftId)
      return (await readPlanDraftResume(owner, { draftId, goalId, planId, expectedRevisionId }))
        .setup
    return openPlanExport(owner, { goalId }, { planId, expectedRevisionId })
  })
}

export async function approveWizardPlanAction(command: unknown, text: unknown, planName?: unknown) {
  return run(async (owner) => {
    if (typeof text !== 'string') throw new PlanStateError()
    const result = await approvePlanImport(owner, command, text, planName)
    if (result.approved) {
      revalidatePath('/')
      revalidatePath('/calendar')
      revalidatePath('/training')
      revalidatePath('/plans')
      revalidatePath(`/training/plan/${result.planId}`)
    }
    return result
  })
}

export async function recoverWizardApprovalAction(command: unknown, text: unknown) {
  return run(async (owner) => {
    if (typeof text !== 'string') throw new PlanStateError()
    const result = await recoverPlanApproval(owner, command, text)
    if (result) {
      revalidatePath('/')
      revalidatePath('/calendar')
      revalidatePath('/training')
      revalidatePath('/plans')
      revalidatePath(`/training/plan/${result.planId}`)
    }
    return result
  })
}

export async function previewRevisionPublicationAction(input: unknown) {
  return run((owner) => previewRevisionPublication(owner, input))
}

export async function sendRevisionPublicationAction(input: unknown) {
  return run((owner) => sendRevisionPublication(owner, input))
}

export async function previewAssessmentPublicationAction(input: unknown) {
  return run((owner) => {
    const parsed = z
      .strictObject({ planId: planUuidSchema, expectedRevisionId: planUuidSchema })
      .parse(input)
    if (parsed.planId !== parsed.expectedRevisionId) throw new PlanConflictError()
    return previewPrePlanAssessmentPublication(owner, { assessmentId: parsed.planId })
  })
}

export async function sendAssessmentPublicationAction(input: unknown) {
  return run(async (owner) => {
    const result = await sendPrePlanAssessmentPublication(owner, input)
    revalidatePath('/calendar')
    return result
  })
}
