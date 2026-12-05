import { z } from 'zod'
import { exportBackgroundSchema, exportConsentSchema } from '@/lib/plan-export'
import { exchangeRequestSchema, EXCHANGE_LIMITS } from '@/schemas/plan-exchange.v1'

const exportArtifactSchema = z
  .object({
    requestId: z.uuid(),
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
      timezone: z.string(),
    })
    .optional(),
  consent: exportConsentSchema,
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

export function normalizeExportFormState(state: ExportFormState): ExportFormState {
  const { experience, firstWorkoutEver, limitationsOrFatigue, ...obsolete } = state.background
  const changed =
    Object.values(obsolete).some((value) => value !== undefined) ||
    Boolean(state.race.date || state.race.distance || state.race.seconds)
  return {
    ...state,
    consent: {
      ...state.consent,
      activityHeartRate: state.consent.recordedActivityMetrics && state.consent.activityHeartRate,
      recordedLaps: state.consent.recordedActivityMetrics && state.consent.recordedLaps,
      limitationsOrFatigue: state.consent.athleteReport && state.consent.limitationsOrFatigue,
    },
    background: {
      experience,
      firstWorkoutEver,
      ...(limitationsOrFatigue ? { limitationsOrFatigue } : {}),
    },
    race: { date: '', distance: '', seconds: '', kind: 'race' },
    // Reissue requests that used the retired manual context form. Existing issued
    // snapshots stay immutable; schedule, consent and response inputs are retained.
    result: changed && state.consent.athleteReport ? undefined : state.result,
    preparedRequest: changed ? undefined : state.preparedRequest,
  }
}
