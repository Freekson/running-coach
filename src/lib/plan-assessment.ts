import { z } from 'zod'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'

export const assessmentPolicyVersion = 'initial-assessment-v1' as const
export const assessmentPrescriptionSchema = z.strictObject({
  kind: z.literal('INITIAL_ASSESSMENT'),
  workoutId: planUuidSchema,
  scheduledDate: z.iso.date(),
  definition: workoutDefinitionSchema,
})
export const assessmentMetadataSchema = z
  .strictObject({
    policyVersion: z.literal(assessmentPolicyVersion),
    selection: z.enum(['included', 'skipped']),
    workoutId: planUuidSchema.optional(),
  })
  .refine(
    (value) => (value.selection === 'included') === !!value.workoutId,
    'Included assessment requires its workout identity',
  )
export const calibrationProvenanceSchema = z.strictObject({
  policyVersion: z.literal('plan-calibration-v1'),
  stage: z.enum(['assessment', 'follow_up']),
  activityIds: z.array(planUuidSchema).max(200),
})
export const workoutFeedbackSchema = z.strictObject({
  effort: z.enum(['easy', 'comfortable', 'hard']).nullable(),
  discomfort: z.boolean().nullable(),
  stoppedEarly: z.boolean().nullable(),
})
const planCommand = z.strictObject({ planId: planUuidSchema, expectedRevisionId: planUuidSchema })
export const saveWorkoutFeedbackSchema = planCommand.extend({
  workoutId: planUuidSchema,
  activityId: planUuidSchema,
  feedback: workoutFeedbackSchema.nullable(),
})
export const keepPlanCalibrationSchema = planCommand.extend({
  evidenceKey: z.string().regex(/^[a-f0-9]{64}$/),
})
export type WorkoutFeedback = z.infer<typeof workoutFeedbackSchema>
export const observedAssessmentSchema = z.strictObject({
  workoutId: planUuidSchema,
  activityId: planUuidSchema,
  startedAt: z.iso.datetime({ offset: true }),
  source: z.literal('GARMIN'),
  durationSeconds: z.number().positive().nullable(),
  durationBasis: z.enum(['timer', 'elapsed', 'unavailable']),
  distanceMeters: z.number().nonnegative().nullable(),
  paceSecondsPerKm: z.number().positive().nullable(),
  paceBasis: z.enum(['timer_distance', 'elapsed_distance', 'recorded_speed', 'unavailable']),
  averageHrBpm: z.number().positive().nullable(),
  maxHrBpm: z.number().positive().nullable(),
  reliable: z.boolean(),
  quality: z.array(z.string()).max(10),
  splits: z
    .array(
      z.strictObject({
        index: z.number().int().nonnegative(),
        distanceMeters: z.number().nonnegative().nullable(),
        durationSeconds: z.number().positive().nullable(),
        averageHrBpm: z.number().positive().nullable(),
        source: z.string(),
      }),
    )
    .max(20),
})
export type ObservedAssessment = z.infer<typeof observedAssessmentSchema>
// The request byte limit is reached before this array can contain 2,048 valid rows.
// Keep the schema bounded without discarding feedback that fits in a request.
export const MAX_PLAN_FEEDBACK_ENTRIES = 2048
export const planCalibrationContextSchema = z.strictObject({
  policyVersion: z.literal('plan-calibration-v1'),
  stage: z.enum(['assessment', 'follow_up']),
  confidence: z.enum(['low', 'moderate']),
  evidenceKey: z.string().regex(/^[a-f0-9]{64}$/),
  activityIds: z.array(planUuidSchema).max(200),
  observations: z.array(observedAssessmentSchema).max(20),
  feedback: z
    .array(
      z.strictObject({
        activityId: planUuidSchema,
        workoutId: planUuidSchema,
        ...workoutFeedbackSchema.shape,
      }),
    )
    .max(MAX_PLAN_FEEDBACK_ENTRIES)
    .optional(),
  guidance: z.array(z.string()).max(10),
})
export type PlanCalibrationContext = z.infer<typeof planCalibrationContextSchema>
export const prePlanAssessmentContextSchema = z.strictObject({
  policyVersion: z.literal('initial-assessment-v2'),
  assessmentRecorded: z.literal(true),
  confidence: z.literal('low'),
  continuousRunning: z.enum(['yes', 'no', 'unsure']).nullable().optional(),
  observation: z
    .strictObject({
      activityId: planUuidSchema,
      startedAt: z.iso.datetime({ offset: true }),
      durationSeconds: z.number().positive().nullable(),
      durationBasis: z.enum(['timer', 'elapsed', 'unavailable']),
      elapsedDurationSeconds: z.number().positive().nullable(),
      movingDurationSeconds: z.number().positive().nullable(),
      distanceMeters: z.number().nonnegative().nullable(),
      paceSecondsPerKm: z.number().positive().nullable(),
      averageHrBpm: z.number().int().positive().max(300).nullable(),
      maxHrBpm: z.number().int().positive().max(300).nullable(),
      reliability: z.enum(['paired_observation', 'partial_observation']),
      splits: z
        .array(
          z.strictObject({
            index: z.number().int().nonnegative(),
            distanceMeters: z.number().nonnegative().nullable(),
            durationSeconds: z.number().nonnegative().nullable(),
            averageHrBpm: z.number().int().positive().max(300).nullable(),
          }),
        )
        .max(20)
        .optional(),
    })
    .optional(),
  feedback: workoutFeedbackSchema.optional(),
  guidance: z.array(z.string()).max(8),
})
export type PrePlanAssessmentContext = z.infer<typeof prePlanAssessmentContextSchema>
export type PlanAssessmentView = {
  planId: string
  revisionId: string
  active: boolean
  selection: 'included' | 'skipped'
  workoutId: string | null
  status: 'planned' | 'awaiting_match' | 'incomplete' | 'completed' | 'skipped'
  result: ObservedAssessment | null
  feedback: WorkoutFeedback | null
  followUps?: { result: ObservedAssessment; feedback: WorkoutFeedback | null }[]
  refinement: {
    available: boolean
    stage: 'assessment' | 'follow_up'
    confidence: 'low' | 'moderate'
    evidenceKey: string
    activityIds: string[]
    newRuns: number
    caution: boolean
  }
}
