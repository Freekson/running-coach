'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { AccountUnavailableError, getCurrentUser } from '@/server/auth/current-user'
import {
  getOwnerContext,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { keepCurrentPlan, saveWorkoutFeedback } from '@/server/plans/assessment/service'
import { PlanConflictError, PlanStateError } from '@/server/plans/transaction'

async function run(operation: (owner: OwnerContext) => Promise<void>) {
  try {
    const user = await getCurrentUser()
    if (!user) return { success: false as const, error: 'Sign in to review your assessment.' }
    await operation(getOwnerContext(user))
    for (const path of ['/', '/plans', '/training/plan', '/calendar'])
      revalidatePath(path, 'layout')
    return { success: true as const }
  } catch (error) {
    if (error instanceof AccountUnavailableError)
      return { success: false as const, error: 'This account is unavailable.' }
    if (error instanceof OwnedResourceNotFoundError)
      return { success: false as const, error: 'This workout or result is unavailable.' }
    if (error instanceof PlanConflictError)
      return {
        success: false as const,
        error: 'The plan or matched result changed. Reload before trying again.',
      }
    if (error instanceof PlanStateError) return { success: false as const, error: error.message }
    if (error instanceof z.ZodError)
      return { success: false as const, error: 'Check the optional feedback and selected workout.' }
    return {
      success: false as const,
      error: 'The assessment could not be saved. Your current plan is preserved.',
    }
  }
}
export async function saveWorkoutFeedbackAction(input: unknown) {
  return run((owner) => saveWorkoutFeedback(owner, input))
}
export async function keepCurrentPlanAction(input: unknown) {
  return run((owner) => keepCurrentPlan(owner, input))
}
