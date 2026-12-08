import { z } from 'zod'

export const providerConnectionStatusSchema = z.object({
  provider: z.enum(['GARMIN', 'INTERVALS', 'OPENAI']),
  status: z.enum([
    'CONNECTED',
    'KEY_SAVED',
    'VERIFICATION_REQUIRED',
    'DISCONNECTED',
    'EXPIRED',
    'ERROR',
  ]),
  createdAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime().nullable(),
})
export type ProviderConnectionStatus = z.infer<typeof providerConnectionStatusSchema>
