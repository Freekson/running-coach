'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { getCurrentUser } from '@/server/auth/current-user'
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import {
  recordPrePlanAssessmentActivity,
  getPrePlanAssessment,
  reschedulePrePlanAssessment,
  preparePrePlanAssessmentPublication,
  skipPrePlanAssessmentForGoal,
  startPrePlanAssessment,
  updatePrePlanAssessmentSettings,
  PrePlanAssessmentUnavailableError,
} from '@/server/plans/assessment/preplan'
import { cancelPrePlanAssessmentPublication } from '@/server/plans/publication'
import { AssessmentCancellationPendingError } from '@/server/plans/assessment/skipped-publication'

const goalIdSchema = z.uuid()

function draftIdFromForm(formData: FormData) {
  const parsed = goalIdSchema.safeParse(formData.get('draftId'))
  return parsed.success ? parsed.data : undefined
}

function assessmentPath(goalId: string, draftId?: string, error?: string) {
  const query = new URLSearchParams()
  if (error) query.set('error', error)
  if (draftId) query.set('draftId', draftId)
  const suffix = query.toString()
  return `/goals/${goalId}/assessment${suffix ? `?${suffix}` : ''}`
}

export async function prepareAssessmentPublicationAction(input: unknown) {
  const parsed = z
    .strictObject({
      goalId: goalIdSchema,
      assessmentId: goalIdSchema,
      selectedDate: z.iso.date(),
      expectedDate: z.iso.date(),
    })
    .safeParse(input)
  if (!parsed.success) return { success: false as const, error: 'Choose a valid assessment date.' }
  const user = await getCurrentUser()
  if (!user) return { success: false as const, error: 'Sign in to publish your assessment.' }
  try {
    const result = await preparePrePlanAssessmentPublication(getOwnerContext(user), parsed.data)
    revalidatePath('/calendar')
    revalidatePath('/plans')
    return { success: true as const, value: result }
  } catch {
    return {
      success: false as const,
      error: 'The assessment changed or could not be updated. Refresh the page and try again.',
    }
  }
}

export async function startAssessmentFromPlanningAction(input: unknown) {
  const parsed = z
    .strictObject({
      goalId: goalIdSchema,
      draftId: goalIdSchema.optional(),
      createNewPlan: z.boolean().optional(),
      restartSkipped: z.boolean().optional(),
    })
    .safeParse(input)
  if (!parsed.success) return { success: false as const, error: 'Choose an available goal.' }
  try {
    const user = await getCurrentUser()
    if (!user) return { success: false as const, error: 'Sign in to start an assessment.' }
    const assessment = await startPrePlanAssessment(getOwnerContext(user), {
      goalId: parsed.data.goalId,
      ...(parsed.data.draftId ? { draftId: parsed.data.draftId } : {}),
      ...(parsed.data.createNewPlan ? { createNewPlan: true } : {}),
      ...(parsed.data.restartSkipped ? { restartSkipped: true } : {}),
      browserTimezone: await getBrowserTimezone(),
      continuousRunning: 'unsure',
      maxSessionMinutes: 20,
    })
    if (assessment.status === 'SKIPPED')
      return { success: true as const, value: { skipped: true as const } }
    if (assessment.status === 'PLAN_CREATED')
      return {
        success: false as const,
        error:
          'This assessment belongs to an existing plan. Update that plan or create a new goal to record another assessment.',
      }
    revalidatePath('/calendar')
    revalidatePath('/plans')
    revalidatePath('/training/plan/new')
    revalidatePath('/goals')
    return { success: true as const, value: null }
  } catch (error) {
    if (error instanceof OwnedResourceNotFoundError)
      return { success: false as const, error: 'Goal not found. Choose one of your active goals.' }
    if (error instanceof AssessmentCancellationPendingError)
      return { success: false as const, error: error.message }
    if (error instanceof PrePlanAssessmentUnavailableError)
      return { success: false as const, error: error.message }
    return {
      success: false as const,
      error: 'The assessment could not be started. Please try again.',
    }
  }
}

export async function startAssessmentAction(formData: FormData) {
  const goalId = goalIdSchema.parse(formData.get('goalId'))
  const draftId = draftIdFromForm(formData)
  const continuousRunning = z
    .enum(['yes', 'no', 'unsure'])
    .optional()
    .parse(formData.get('continuousRunning') || undefined)
  const maxSessionMinutes = z.coerce
    .number()
    .int()
    .min(5)
    .max(20)
    .parse(formData.get('maxSessionMinutes'))
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  try {
    await startPrePlanAssessment(getOwnerContext(user), {
      goalId,
      restartSkipped: true,
      ...(draftId ? { draftId } : {}),
      continuousRunning,
      maxSessionMinutes,
      browserTimezone: await getBrowserTimezone(),
    })
  } catch (error) {
    redirect(
      assessmentPath(
        goalId,
        draftId,
        error instanceof AssessmentCancellationPendingError ? 'cancel' : 'start',
      ),
    )
  }
  revalidatePath('/calendar')
  revalidatePath('/plans')
  redirect(assessmentPath(goalId, draftId))
}

export async function rescheduleAssessmentAction(formData: FormData) {
  const assessmentId = goalIdSchema.parse(formData.get('assessmentId'))
  const goalId = goalIdSchema.parse(formData.get('goalId'))
  const draftId = draftIdFromForm(formData)
  const date = z.iso.date().parse(formData.get('scheduledDate'))
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  const owner = getOwnerContext(user)
  try {
    const assessment = await getPrePlanAssessment(owner, goalId)
    if (!assessment || assessment.id !== assessmentId) throw new Error('Assessment unavailable')
    await reschedulePrePlanAssessment(owner, assessmentId, date)
  } catch {
    redirect(assessmentPath(goalId, draftId, 'reschedule'))
  }
  revalidatePath('/calendar')
  revalidatePath('/plans')
  redirect(`/goals/${goalId}/assessment?rescheduled=1${draftId ? `&draftId=${draftId}` : ''}`)
}

export async function updateAssessmentSettingsAction(formData: FormData) {
  const goalId = goalIdSchema.parse(formData.get('goalId'))
  const draftId = draftIdFromForm(formData)
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  try {
    await updatePrePlanAssessmentSettings(getOwnerContext(user), {
      goalId,
      assessmentId: formData.get('assessmentId'),
      expectedUpdatedAt: formData.get('expectedUpdatedAt'),
      continuousRunning: formData.get('continuousRunning'),
      maxSessionMinutes: formData.get('maxSessionMinutes'),
      ...(draftId ? { draftId } : {}),
    })
  } catch {
    redirect(assessmentPath(goalId, draftId, 'settings'))
  }
  revalidatePath('/calendar')
  revalidatePath('/plans')
  redirect(assessmentPath(goalId, draftId))
}

export async function matchAssessmentAction(formData: FormData) {
  const assessmentId = goalIdSchema.parse(formData.get('assessmentId'))
  const goalId = goalIdSchema.parse(formData.get('goalId'))
  const draftId = draftIdFromForm(formData)
  const activityId = goalIdSchema.parse(formData.get('activityId'))
  const effort = z
    .enum(['easy', 'comfortable', 'hard'])
    .optional()
    .parse(formData.get('effort') || undefined)
  const discomfort = z
    .enum(['yes', 'no'])
    .optional()
    .parse(formData.get('discomfort') || undefined)
  const stoppedEarly = z
    .enum(['yes', 'no'])
    .optional()
    .parse(formData.get('stoppedEarly') || undefined)
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  try {
    await recordPrePlanAssessmentActivity(getOwnerContext(user), assessmentId, activityId, {
      effort,
      ...(discomfort ? { discomfort: discomfort === 'yes' } : {}),
      ...(stoppedEarly ? { stoppedEarly: stoppedEarly === 'yes' } : {}),
    })
  } catch {
    redirect(assessmentPath(goalId, draftId, 'record'))
  }
  revalidatePath('/calendar')
  revalidatePath('/plans')
  redirect(assessmentPath(goalId, draftId))
}

export async function skipAndCreatePlanAction(formData: FormData) {
  const goalId = goalIdSchema.parse(formData.get('goalId'))
  const draftId = draftIdFromForm(formData)
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  const owner = getOwnerContext(user)
  const assessment = await skipPrePlanAssessmentForGoal(owner, goalId, await getBrowserTimezone())
  try {
    await cancelPrePlanAssessmentPublication(owner, assessment.id)
  } catch {
    revalidatePath('/calendar')
    revalidatePath('/plans')
    redirect(assessmentPath(goalId, draftId, 'cancel'))
  }
  revalidatePath('/calendar')
  revalidatePath('/plans')
  redirect(`/training/plan/new?goalId=${goalId}${draftId ? `&draftId=${draftId}` : ''}`)
}
