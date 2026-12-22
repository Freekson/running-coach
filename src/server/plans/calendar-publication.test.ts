import { expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { calendarPublicationState } from './calendar-publication'

it('distinguishes a published workout from a confirmed removal', () => {
  const receipt = {
    status: 'SUCCESS',
    operation: 'CREATE',
    remoteEventId: 42,
    publishedAt: new Date('2026-12-20T00:00:00Z'),
    lastConfirmedPayload: null,
    pendingWrite: null,
    leaseToken: null,
  }
  expect(calendarPublicationState(receipt)).toEqual({
    cancellationRequired: true,
    recoveryRequired: false,
  })
  expect(calendarPublicationState({ ...receipt, operation: 'CANCEL' })).toEqual({
    cancellationRequired: false,
    recoveryRequired: false,
  })
})

it('requires recovery before cancelling a failed unresolved write', () => {
  expect(
    calendarPublicationState({
      status: 'FAILED',
      operation: 'CREATE',
      remoteEventId: null,
      publishedAt: null,
      lastConfirmedPayload: null,
      pendingWrite: { kind: 'LEGACY' },
      leaseToken: null,
    }),
  ).toEqual({ cancellationRequired: true, recoveryRequired: true })
})
