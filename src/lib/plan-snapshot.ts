import { z } from 'zod'
import { planContentSchema, planUuidSchema } from '@/schemas/plan-content.v1'
import { planConstraintsSchema } from './plan-constraints'
import { assessmentMetadataSchema, calibrationProvenanceSchema } from './plan-assessment'

export const planSnapshotSchema = planContentSchema.omit({ workouts: true }).extend({
  constraints: planConstraintsSchema,
  goal: z.json(),
  purpose: z.literal('RUNNING_FITNESS').optional(),
  skippedWorkoutIds: z.array(planUuidSchema).optional(),
  initialAssessment: assessmentMetadataSchema.optional(),
  prePlanAssessmentId: planUuidSchema.optional(),
  calibration: calibrationProvenanceSchema.optional(),
})

export function skippedWorkoutIds(snapshot: unknown): string[] {
  return (
    z.object({ skippedWorkoutIds: z.array(planUuidSchema).optional() }).parse(snapshot)
      .skippedWorkoutIds ?? []
  )
}
