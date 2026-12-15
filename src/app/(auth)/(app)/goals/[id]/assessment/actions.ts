'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { getCurrentUser } from '@/server/auth/current-user'
import { getOwnerContext } from '@/server/authorization/ownership'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import {
  recordPrePlanAssessmentActivity,
  getPrePlanAssessment,
  reschedulePrePlanAssessment,
  skipPrePlanAssessmentForGoal,
  startPrePlanAssessment,
} from '@/server/plans/assessment/preplan'
import { cancelPrePlanAssessmentPublication } from '@/server/plans/publication'

const goalIdSchema = z.uuid()

export async function startAssessmentAction(formData: FormData) {
  const goalId = goalIdSchema.parse(formData.get('goalId'))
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
  await startPrePlanAssessment(getOwnerContext(user), {
    goalId,
    continuousRunning,
    maxSessionMinutes,
    browserTimezone: await getBrowserTimezone(),
  })
  revalidatePath('/calendar')
  redirect(`/goals/${goalId}/assessment`)
}

export async function rescheduleAssessmentAction(formData: FormData) {
  const assessmentId = goalIdSchema.parse(formData.get('assessmentId'))
  const goalId = goalIdSchema.parse(formData.get('goalId'))
  const date = z.iso.date().parse(formData.get('scheduledDate'))
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  const owner = getOwnerContext(user)
  try {
    const assessment = await getPrePlanAssessment(owner, goalId)
    if (!assessment || assessment.id !== assessmentId) throw new Error('Assessment unavailable')
    await reschedulePrePlanAssessment(owner, assessmentId, date)
  } catch {
    redirect(`/goals/${goalId}/assessment?error=reschedule`)
  }
  revalidatePath('/calendar')
  redirect(`/goals/${goalId}/assessment?rescheduled=1`)
}

export async function matchAssessmentAction(formData: FormData) {
  const assessmentId = goalIdSchema.parse(formData.get('assessmentId'))
  const goalId = goalIdSchema.parse(formData.get('goalId'))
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
  await recordPrePlanAssessmentActivity(getOwnerContext(user), assessmentId, activityId, {
    effort,
    ...(discomfort ? { discomfort: discomfort === 'yes' } : {}),
    ...(stoppedEarly ? { stoppedEarly: stoppedEarly === 'yes' } : {}),
  })
  revalidatePath('/calendar')
  redirect(`/goals/${goalId}/assessment`)
}

export async function skipAndCreatePlanAction(formData: FormData) {
  const goalId = goalIdSchema.parse(formData.get('goalId'))
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  const owner = getOwnerContext(user)
  const assessment = await skipPrePlanAssessmentForGoal(owner, goalId, await getBrowserTimezone())
  try {
    await cancelPrePlanAssessmentPublication(owner, assessment.id)
  } catch {
    redirect(`/goals/${goalId}/assessment?error=cancel`)
  }
  revalidatePath('/calendar')
  redirect(`/training/plan/new?goalId=${goalId}`)
}
