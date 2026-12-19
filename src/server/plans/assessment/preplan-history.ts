import { z } from 'zod'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'

const missedSessionSchema = z.object({
  id: z.uuid(),
  date: z.iso.date(),
  timezone: z.string(),
  definition: workoutDefinitionSchema,
})

const assessmentSetupSchema = z.object({
  draftId: z.uuid().optional(),
  maxSessionMinutes: z.number().int().min(1).max(20),
})

export function readAssessmentSetup(result: unknown) {
  const parsed = z.object({ assessmentSetup: assessmentSetupSchema }).safeParse(result)
  return parsed.success ? parsed.data.assessmentSetup : null
}

/** Older result payloads contain only the observation; retain their existing fields. */
export function readMissedAssessmentSessions(result: unknown) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return []
  const value = z.object({ missedSessions: z.array(missedSessionSchema).optional() }).parse(result)
  return value.missedSessions ?? []
}
