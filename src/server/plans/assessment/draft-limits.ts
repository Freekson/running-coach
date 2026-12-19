import 'server-only'

import type { Prisma } from '@prisma/client'
import { estimateWorkout } from '@/lib/workout-estimate'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { PlanStateError } from '../transaction'
import { readAssessmentSetup } from './preplan-history'

export class AssessmentDraftLimitError extends PlanStateError {
  constructor() {
    super('Shorten or skip the pending assessment before reducing this draft’s session limit.')
  }
}

export function assessmentExceedsDraftLimit(definition: unknown, maxSessionMinutes: number | null) {
  if (maxSessionMinutes === null) return false
  const estimate = estimateWorkout(workoutDefinitionSchema.parse(definition)).durationSeconds
  return estimate.incomplete || estimate.max > maxSessionMinutes * 60
}

/** Ignore obsolete draft links, but never use another owner's draft as a limit. */
export async function assessmentDraftLimitConflict(
  tx: Pick<Prisma.TransactionClient, 'planDraft'>,
  assessment: {
    userId: string
    goalId: string
    status: string
    result: unknown
    definition: unknown
  },
) {
  if (!['PENDING', 'NO_DATA'].includes(assessment.status)) return false
  const draftId = readAssessmentSetup(assessment.result)?.draftId
  if (!draftId) return false
  const draft = await tx.planDraft.findFirst({
    where: {
      id: draftId,
      userId: assessment.userId,
      goalId: assessment.goalId,
      planId: null,
      state: { not: 'APPROVED' },
    },
    select: { maxSessionMinutes: true },
  })
  return draft ? assessmentExceedsDraftLimit(assessment.definition, draft.maxSessionMinutes) : false
}
