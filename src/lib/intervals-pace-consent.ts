import { z } from 'zod'

export const intervalsPaceConsentSchema = z.strictObject({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.number().int().positive(),
  fields: z
    .array(z.enum(['threshold_pace', 'pace_zones', 'pace_zone_names']))
    .min(1)
    .max(3),
})
export type IntervalsPaceConsent = z.infer<typeof intervalsPaceConsentSchema>

export const intervalsPaceConsentDescription =
  'Publishing this workout needs missing Intervals.icu Run settings. Allow adding a delivery reference threshold of 5:00 /km and/or default pace zones only where missing. These are delivery references, not fitness measurements, and can affect pace zones and load estimates in Intervals.icu. Existing values will be preserved. Garmin forwarding and watch receipt remain unverified.'
