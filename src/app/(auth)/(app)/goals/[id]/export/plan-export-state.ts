import { z } from 'zod'
import { exportBackgroundSchema, exportConsentSchema } from '@/lib/plan-export'
import { exchangeRequestSchema, EXCHANGE_LIMITS } from '@/schemas/plan-exchange.v1'

const exportArtifactSchema = z
  .object({
    requestId: z.uuid(),
    sourceRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    json: z.string().max(EXCHANGE_LIMITS.requestBytes),
    prompt: z.string().max(EXCHANGE_LIMITS.requestBytes),
    bytes: z.number().nonnegative(),
  })
  .refine((artifact) => {
    try {
      const packet = z.object({ request: exchangeRequestSchema }).parse(JSON.parse(artifact.json))
      return packet.request.requestId === artifact.requestId
    } catch {
      return false
    }
  })

export const exportFormStateSchema = z.object({
  constraints: z
    .object({
      sessionsPerWeek: z.number(),
      availableWeekdays: z.array(z.number()),
      maxSessionMinutes: z.number().nullable(),
      startDate: z.string().nullable(),
      eventDate: z.string().nullable().optional(),
      timezone: z.string(),
    })
    .optional(),
  consent: exportConsentSchema,
  feedbackConsentExplicit: z.boolean().optional(),
  initialAssessment: z.boolean().optional(),
  background: exportBackgroundSchema,
  start: z.string().max(10),
  length: z.enum(['14', '21', '28']),
  result: exportArtifactSchema.optional(),
  preparedRequest: z
    .object({ consent: exportConsentSchema, artifact: exportArtifactSchema })
    .optional(),
  race: z.object({
    date: z.string().max(10),
    distance: z.string().max(20),
    seconds: z.string().max(20),
    kind: z.enum(['race', 'test', 'historical_pb']),
  }),
})
export type ExportFormState = z.infer<typeof exportFormStateSchema>

const artifactConsentSchema = z.object({ request: z.object({ consent: exportConsentSchema }) })
function includesCoreData(consent: z.infer<typeof exportConsentSchema>) {
  return (
    consent.recordedActivityMetrics &&
    consent.activityHeartRate &&
    consent.recordedLaps &&
    consent.athleteReport
  )
}
function artifactIncludesCoreData(artifact: ExportFormState['result'], feedbackConsent: boolean) {
  if (!artifact) return true
  try {
    const parsed: unknown = JSON.parse(artifact.json)
    if (!z.object({ request: z.object({ schemaVersion: z.literal(2) }) }).safeParse(parsed).success)
      return false
    const packet = artifactConsentSchema.parse(parsed)
    return (
      includesCoreData(packet.request.consent) &&
      Boolean(packet.request.consent.assessmentFeedback) === feedbackConsent
    )
  } catch {
    return false
  }
}

export function normalizeExportFormState(state: ExportFormState): ExportFormState {
  const { experience, firstWorkoutEver, limitationsOrFatigue, ...obsolete } = state.background
  const changed =
    Object.values(obsolete).some((value) => value !== undefined) ||
    Boolean(state.race.date || state.race.distance || state.race.seconds)
  const feedbackConsent = Boolean(state.feedbackConsentExplicit && state.consent.assessmentFeedback)
  const coreChanged =
    !includesCoreData(state.consent) ||
    Boolean(state.consent.assessmentFeedback) !== feedbackConsent
  return {
    ...state,
    consent: {
      ...state.consent,
      assessmentFeedback: feedbackConsent,
      recordedActivityMetrics: true,
      activityHeartRate: true,
      recordedLaps: true,
      athleteReport: true,
      // Preserve the previous effective sensitive-note choice when restoring
      // legacy state; including background must not activate a hidden health opt-in.
      limitationsOrFatigue: state.consent.athleteReport && state.consent.limitationsOrFatigue,
    },
    background: {
      experience,
      firstWorkoutEver,
      ...(limitationsOrFatigue ? { limitationsOrFatigue } : {}),
    },
    race: { date: '', distance: '', seconds: '', kind: 'race' },
    // Reissue retired context or core-excluded requests, never relabel their
    // immutable payloads. Keep schedule, optional health choices and response text.
    result:
      coreChanged ||
      (changed && state.consent.athleteReport) ||
      !artifactIncludesCoreData(state.result, feedbackConsent)
        ? undefined
        : state.result,
    preparedRequest:
      coreChanged ||
      changed ||
      (state.preparedRequest &&
        (!includesCoreData(state.preparedRequest.consent) ||
          (state.preparedRequest.consent.assessmentFeedback && !state.feedbackConsentExplicit) ||
          !artifactIncludesCoreData(
            state.preparedRequest.artifact,
            Boolean(state.preparedRequest.consent.assessmentFeedback),
          )))
        ? undefined
        : state.preparedRequest,
  }
}
