'use server'

import { z } from 'zod'
import { exportScheduleSchema } from '@/lib/plan-export'
import { GoalFeasibilityError } from '@/server/goals/feasibility'
import { AccountUnavailableError, getCurrentUser } from '@/server/auth/current-user'
import {
  getOwnerContext,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import {
  issuePlanExport,
  openPlanExport,
  validatePlanExportArtifact,
} from '@/server/plans/exchange/export'
import { updatePlanDraftConstraints } from '@/server/plans/drafts'
import {
  PlanExportValidationError,
  exportValidationMessage,
} from '@/server/plans/exchange/export-errors'
import { PlanConflictError, PlanStateError, RefreshWindowError } from '@/server/plans/transaction'
import { AssessmentPendingError } from '@/server/plans/assessment/skipped-publication'
import { AssessmentDraftLimitError } from '@/server/plans/assessment/draft-limits'

async function run<T>(operation: (owner: OwnerContext) => Promise<T>) {
  try {
    const user = await getCurrentUser()
    if (!user) return { success: false as const, error: 'Sign in to export a plan request.' }
    return { success: true as const, value: await operation(getOwnerContext(user)) }
  } catch (error) {
    if (error instanceof PlanExportValidationError)
      return { success: false as const, error: error.message }
    if (error instanceof GoalFeasibilityError)
      return { success: false as const, error: error.message }
    if (error instanceof AccountUnavailableError)
      return { success: false as const, error: 'This account is unavailable.' }
    if (error instanceof OwnedResourceNotFoundError)
      return { success: false as const, error: 'Goal or draft not found.' }
    if (error instanceof RefreshWindowError)
      return { success: false as const, error: error.message }
    if (error instanceof AssessmentPendingError || error instanceof AssessmentDraftLimitError)
      return { success: false as const, error: error.message }
    if (error instanceof PlanConflictError)
      return {
        success: false as const,
        error: 'The draft or plan changed. Reopen the request and try again.',
        recovery: 'schedule' as const,
      }
    if (error instanceof z.ZodError)
      return { success: false as const, error: exportValidationMessage(error) }
    if (error instanceof PlanStateError)
      return {
        success: false as const,
        error:
          'This draft cannot be exported in its current state. Return to Goal & Schedule and reopen the request.',
      }
    return {
      success: false as const,
      error: 'The request could not be prepared. Please try again.',
    }
  }
}

export async function openPlanExportAction(input: unknown) {
  return run((owner) => openPlanExport(owner, input))
}
export async function previewPlanExportAction(input: unknown) {
  return run((owner) => issuePlanExport(owner, input))
}
export async function validatePlanExportAction(input: unknown) {
  return run((owner) => validatePlanExportArtifact(owner, input))
}
export async function saveExportScheduleAction(input: unknown) {
  return run(async (owner) => {
    const parsed = exportScheduleSchema.parse(input)
    const draft = await updatePlanDraftConstraints(
      owner,
      parsed.draftId,
      parsed.constraints,
      parsed.expectedVersion,
      parsed.runningBackground,
    )
    return {
      version: draft.version,
      constraints: draft.constraints,
      runningBackground: parsed.runningBackground,
    }
  })
}
