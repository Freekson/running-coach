'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { getCurrentUser, AccountUnavailableError } from '@/server/auth/current-user'
import {
  getOwnerContext,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import {
  cleanupEndedPlan,
  deletePlanDraft,
  endTrainingPlan,
  pauseTrainingPlan,
} from '@/server/plans/lifecycle'
import { PlanConflictError, PlanStateError } from '@/server/plans/transaction'
import { endPlanSchema, type LifecycleResult } from '@/lib/plan-lifecycle'
import { deleteAssessmentSetup } from '@/server/plans/assessment/delete-setup'
import { renameTrainingPlan } from '@/server/plans/name'

async function run(operation: (owner: OwnerContext) => Promise<unknown>): Promise<LifecycleResult> {
  try {
    const user = await getCurrentUser()
    if (!user) return { success: false, error: 'Sign in to manage your plans.' }
    await operation(getOwnerContext(user))
    for (const path of ['/plans', '/calendar', '/training/plan', '/goals'])
      revalidatePath(path, 'layout')
    revalidatePath('/')
    return { success: true }
  } catch (error) {
    if (error instanceof PlanConflictError)
      return {
        success: false,
        error: 'This plan or draft changed on another device. Reload Plans before trying again.',
      }
    if (error instanceof PlanStateError) return { success: false, error: error.message }
    if (error instanceof OwnedResourceNotFoundError)
      return { success: false, error: 'Plan or draft unavailable. Reload Plans.' }
    if (error instanceof AccountUnavailableError)
      return { success: false, error: 'This account is unavailable.' }
    if (error instanceof z.ZodError)
      return { success: false, error: 'Check the plan action and confirm your choice.' }
    return {
      success: false,
      error:
        'This action could not be confirmed. Reload Plans to check its status before retrying.',
    }
  }
}
export async function deleteDraftAction(input: unknown) {
  return run((owner) => deletePlanDraft(owner, input))
}
export async function renamePlanAction(input: unknown) {
  return run((owner) => renameTrainingPlan(owner, input))
}
export async function deleteAssessmentAction(input: unknown) {
  let draftId: string | null = null
  const result = await run(async (owner) => {
    const deleted = await deleteAssessmentSetup(owner, input)
    draftId = deleted.draftId
  })
  if (!result.success) {
    revalidatePath('/plans', 'layout')
    return result
  }
  return { success: true as const, draftId }
}
export async function endPlanAction(input: unknown) {
  return run(async (owner) => {
    const command = endPlanSchema.parse(input)
    await endTrainingPlan(owner, command)
    const cleanup = await cleanupEndedPlan(owner, {
      planId: command.planId,
      expectedRevisionId: command.expectedRevisionId,
      confirm: true,
    })
    if (!cleanup.finished) {
      revalidatePath('/plans', 'layout')
      revalidatePath('/calendar', 'layout')
      throw new PlanStateError(
        'The plan finished. Some workouts could not be removed from Intervals.icu. Retry workout removal.',
      )
    }
  })
}
export async function retryPlanCleanupAction(input: unknown) {
  return run(async (owner) => {
    const cleanup = await cleanupEndedPlan(owner, input)
    if (!cleanup.finished)
      throw new PlanStateError('Workouts could not be removed from Intervals.icu. Please retry.')
  })
}

export async function pausePlanAction(input: unknown) {
  return run(async (owner) => {
    await pauseTrainingPlan(owner, input)
    const cleanup = await cleanupEndedPlan(owner, input)
    if (!cleanup.finished) {
      for (const path of ['/plans', '/calendar', '/training/plan']) revalidatePath(path, 'layout')
      revalidatePath('/')
      throw new PlanStateError(
        'Plan paused. Some workouts could not be removed from Intervals.icu. Retry workout removal in Plans.',
      )
    }
  })
}
