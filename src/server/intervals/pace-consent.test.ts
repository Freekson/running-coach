import { expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { IntervalsPaceConsentRequiredError, requireIntervalsPaceConsent } from './pace-consent'
import type { IntervalsPaceConsent } from '@/lib/intervals-pace-consent'

const input = {
  userId: 'owner-a',
  nonce: Buffer.alloc(12, 24),
  context: 'publication:revision:payload',
  before: { id: 123, types: ['Run'], threshold_pace: null },
  patch: { threshold_pace: 1000 / 300 },
  now: new Date('2026-12-08T12:00:00Z'),
}
function challenge(): IntervalsPaceConsent {
  try {
    requireIntervalsPaceConsent(input)
  } catch (error) {
    if (error instanceof IntervalsPaceConsentRequiredError) return error.confirmation
    throw error
  }
  throw new Error('Expected confirmation')
}
it('allows only the exact reviewed change and exposes no credential binding', () => {
  const consent = challenge()
  expect(consent.fields).toEqual(['threshold_pace'])
  expect(Object.keys(consent).sort()).toEqual(['expiresAt', 'fields', 'token'])
  expect(() => requireIntervalsPaceConsent({ ...input, consent })).not.toThrow()
})
it.each([
  { userId: 'owner-b' },
  { nonce: Buffer.alloc(12, 25) },
  { context: 'different-publication' },
  { before: { id: 456, types: ['Run'], threshold_pace: null } },
  { patch: { threshold_pace: 4 } },
  { now: new Date('2026-12-08T12:05:01Z') },
])('requires fresh consent when binding changes: %j', (change) => {
  expect(() => requireIntervalsPaceConsent({ ...input, ...change, consent: challenge() })).toThrow(
    IntervalsPaceConsentRequiredError,
  )
})
it('rejects tampered fields, expiry and tokens', () => {
  const consent = challenge()
  for (const changed of [
    { ...consent, fields: ['pace_zones'] as const },
    { ...consent, expiresAt: consent.expiresAt + 1 },
    { ...consent, token: '0'.repeat(64) },
  ]) {
    expect(() =>
      requireIntervalsPaceConsent({
        ...input,
        consent: { ...changed, fields: [...changed.fields] },
      }),
    ).toThrow(IntervalsPaceConsentRequiredError)
  }
})
