'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { getCurrentUser, AccountUnavailableError } from '@/server/auth/current-user'
import {
  getOwnerContext,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { cleanupEndedPlan, deletePlanDraft, endTrainingPlan } from '@/server/plans/lifecycle'
import { PlanConflictError, PlanStateError } from '@/server/plans/transaction'
import { endPlanSchema, type LifecycleResult } from '@/lib/plan-lifecycle'

async function run(operation: (owner: OwnerContext) => Promise<unknown>): Promise<LifecycleResult> {
  try {
    const user = await getCurrentUser()
    if (!user) return { success: false, error: 'Sign in to manage your plans.' }
    await operation(getOwnerContext(user))
    for (const path of ['/app/plans', '/app/calendar', '/app/training/plan', '/app/goals'])
      revalidatePath(path, 'layout')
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
export async function endPlanAction(input: unknown) {
  return run(async (owner) => {
    const command = endPlanSchema.parse(input)
    const result = await endTrainingPlan(owner, command)
    if (result.changed && command.removeRemoteWorkouts)
      await cleanupEndedPlan(owner, {
        planId: command.planId,
        expectedRevisionId: command.expectedRevisionId,
        confirm: true,
      })
  })
}
export async function retryPlanCleanupAction(input: unknown) {
  return run((owner) => cleanupEndedPlan(owner, input))
}
