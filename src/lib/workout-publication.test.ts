import { expect, it } from 'vitest'
import {
  isStalePublication,
  publicationStatusAt,
  publicationStatusLabel,
  publicationStatusSchema,
} from './workout-publication'

it('exposes four statuses and shows expired publication leases as failed', () => {
  const now = new Date('2026-01-01T12:00:00Z')
  expect(
    publicationStatusAt({ status: 'RUNNING', leaseExpiresAt: new Date(now.getTime() - 1) }, now),
  ).toBe('FAILED')
  expect(
    publicationStatusAt({ status: 'RUNNING', leaseExpiresAt: new Date(now.getTime() + 1) }, now),
  ).toBe('RUNNING')
  expect(publicationStatusAt({ status: 'SUCCESS', leaseExpiresAt: null }, now)).toBe('SUCCESS')
  expect(publicationStatusSchema.options).toEqual(['PENDING', 'RUNNING', 'SUCCESS', 'FAILED'])
  expect(publicationStatusSchema.safeParse('UNCERTAIN').success).toBe(false)
})

it('distinguishes a completed cancellation from a publication', () => {
  expect(publicationStatusLabel('SUCCESS', 'CREATE')).toBe('Published to Intervals.icu')
  expect(publicationStatusLabel('SUCCESS', 'CANCEL')).toBe('Removed from Intervals.icu')
})

it('distinguishes reconciled old intents from a stale request error', () => {
  expect(isStalePublication({ status: 'FAILED', errorCode: 'OBSOLETE_INTENT' })).toBe(true)
  expect(isStalePublication({ status: 'FAILED', errorCode: 'STALE_REVISION' })).toBe(false)
})
