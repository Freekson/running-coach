import 'server-only'

import { createHmac, timingSafeEqual } from 'node:crypto'
import { intervalsPaceConsentSchema, type IntervalsPaceConsent } from '@/lib/intervals-pace-consent'
import {
  IntervalsPaceError,
  type IntervalsRunSettings,
  type IntervalsPacePatch,
} from './pace-policy'

const lifetimeMs = 5 * 60_000

export class IntervalsPaceConsentRequiredError extends IntervalsPaceError {
  constructor(readonly confirmation: IntervalsPaceConsent) {
    super('CONFIGURATION_CONFIRMATION_REQUIRED')
  }
}

/** Credential-bound capability: no secret, nonce or provider payload leaves the server.
 * Changing owner, publication, credential, settings or expiry invalidates consent. */
export function requireIntervalsPaceConsent(input: {
  userId: string
  nonce: Uint8Array
  context: string
  before: IntervalsRunSettings
  patch: IntervalsPacePatch
  now: Date
  consent?: IntervalsPaceConsent
}) {
  const fields = intervalsPaceConsentSchema.shape.fields.parse(Object.keys(input.patch))
  function token(expiresAt: number) {
    return createHmac('sha256', input.nonce)
      .update(
        JSON.stringify({
          userId: input.userId,
          context: input.context,
          before: input.before,
          patch: input.patch,
          expiresAt,
        }),
      )
      .digest('hex')
  }
  const parsed = intervalsPaceConsentSchema.safeParse(input.consent)
  if (parsed.success) {
    const consent = parsed.data
    const remaining = consent.expiresAt - input.now.getTime()
    if (
      remaining > 0 &&
      remaining <= lifetimeMs &&
      JSON.stringify(consent.fields) === JSON.stringify(fields) &&
      timingSafeEqual(
        Buffer.from(consent.token, 'hex'),
        Buffer.from(token(consent.expiresAt), 'hex'),
      )
    )
      return
  }
  const expiresAt = input.now.getTime() + lifetimeMs
  throw new IntervalsPaceConsentRequiredError({ token: token(expiresAt), expiresAt, fields })
}
