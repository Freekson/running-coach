import 'server-only'

import type { Prisma } from '@prisma/client'
import { estimateWorkout } from '@/lib/workout-estimate'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { PlanStateError } from '../transaction'

export class AssessmentDraftLimitError extends PlanStateError {
  constructor() {
    super(
      'Complete the pending assessment before reducing this draft’s session limit below its duration.',
    )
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
    setupId: string
    status: string
    definition: unknown
  },
) {
  if (!['PENDING', 'NO_DATA'].includes(assessment.status)) return false
  const draft = await tx.planDraft.findFirst({
    where: {
      userId: assessment.userId,
      setups: { some: { id: assessment.setupId, userId: assessment.userId } },
      planId: null,
      state: { not: 'APPROVED' },
    },
    select: { maxSessionMinutes: true },
  })
  return draft ? assessmentExceedsDraftLimit(assessment.definition, draft.maxSessionMinutes) : false
}
