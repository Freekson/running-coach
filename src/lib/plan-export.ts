import { z } from 'zod'
import { localDateSchema } from './goals'
import { planConstraintsSchema, timezoneSchema } from './plan-constraints'
import { dateWindowSchema, planUuidSchema } from '@/schemas/plan-content.v1'
import {
  runningBackgroundSchema,
  type FeasibilityContext,
  type RunningBackground,
} from './goal-feasibility'

export const exportConsentSchema = z.strictObject({
  recordedActivityMetrics: z.boolean(),
  activityHeartRate: z.boolean(),
  recordedLaps: z.boolean(),
  athleteReport: z.boolean(),
  limitationsOrFatigue: z.boolean(),
  recovery: z.boolean(),
  assessmentFeedback: z.boolean().optional(),
})
export const defaultExportConsent: ExportConsent = {
  recordedActivityMetrics: true,
  activityHeartRate: true,
  recordedLaps: true,
  athleteReport: true,
  limitationsOrFatigue: false,
  recovery: false,
  assessmentFeedback: true,
}
const optionalText = z.string().trim().max(1000).optional()
export const exportBackgroundSchema = z.strictObject({
  experience: z.enum(['new_runner', 'returning_runner', 'currently_training', 'unknown']),
  firstWorkoutEver: z.boolean().nullable(),
  previousExperience: optionalText,
  easyEffort: optionalText,
  crossTraining: optionalText,
  preferredWorkoutTypes: optionalText,
  limitationsOrFatigue: optionalText,
  raceOrTestResults: z
    .array(
      z.strictObject({
        date: localDateSchema,
        distanceMeters: z.number().positive().max(1000000),
        elapsedSeconds: z.number().positive().max(10000000),
        kind: z.enum(['race', 'test', 'historical_pb']),
      }),
    )
    .max(5)
    .optional(),
})
export const exportSelectionSchema = z.strictObject({
  draftId: planUuidSchema,
  expectedVersion: z.number().int().nonnegative(),
  allowedDetailWindow: dateWindowSchema,
  consent: exportConsentSchema,
  background: exportBackgroundSchema.optional(),
  // Internal self-report metadata is independent of consent to include it in AI JSON.
  runningBackground: runningBackgroundSchema.optional(),
  initialAssessment: z.boolean().optional(),
})
export const openExportSchema = z.strictObject({
  goalId: planUuidSchema.nullable(),
  browserTimezone: timezoneSchema.optional(),
})
export const exportScheduleSchema = z.strictObject({
  draftId: planUuidSchema,
  expectedVersion: z.number().int().nonnegative(),
  constraints: planConstraintsSchema,
  runningBackground: runningBackgroundSchema.optional(),
})
export type ExportConsent = z.infer<typeof exportConsentSchema>
export type ExportBackground = z.infer<typeof exportBackgroundSchema>
export type ExportSelection = z.infer<typeof exportSelectionSchema>
export type ExportSetup = {
  feasibilityContext?: FeasibilityContext
  runningBackground?: RunningBackground
  mode?: 'initial' | 'refresh'
  goalName: string
  /** Read-only browser recovery metadata; never a scheduling constraint. */
  goalDate?: string | null
  draftId: string
  version: number
  constraints: z.infer<typeof planConstraintsSchema>
  measurementSystem: 'METRIC' | 'IMPERIAL'
  today: string
  completedPlanDay?: string
}
export type ExportArtifact = {
  requestId: string
  /** Opaque source version, kept outside the package shared with ChatGPT. */
  sourceRevision?: string
  json: string
  prompt: string
  bytes: number
}
export type PlanDraftResume = {
  goalId: string | null
  setup: ExportSetup
  recoveryJson?: string
}
