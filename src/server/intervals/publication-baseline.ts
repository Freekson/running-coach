import 'server-only'

import type { WorkoutPublication } from '@prisma/client'
import { z } from 'zod'
import { isStalePublication } from '@/lib/workout-publication'
import {
  publicationPayloadHash,
  publicationPayloadSchema,
  type PublicationPayload,
} from './publication-contract'

/** Retain recovery for older receipts and failures after a previous remote effect. */
export function needsPublicationRecovery(
  row: Pick<
    WorkoutPublication,
    'status' | 'pendingWrite' | 'leaseToken' | 'attemptCount' | 'remoteEventId' | 'errorCode'
  >,
) {
  return (
    !!row.pendingWrite ||
    !!row.leaseToken ||
    (row.status === 'FAILED' &&
      !isStalePublication({ status: 'FAILED', errorCode: row.errorCode }) &&
      row.errorCode !== 'RECOVERY_REQUIRED' &&
      (row.attemptCount > 1 || row.remoteEventId != null))
  )
}

/** A superseded intent is settled only if readback confirmed it or its absence. */
export function hasSettledSupersededIntent(
  row: Pick<
    WorkoutPublication,
    | 'status'
    | 'localWorkoutId'
    | 'payload'
    | 'payloadHash'
    | 'lastConfirmedPayload'
    | 'pendingWrite'
    | 'leaseToken'
    | 'errorCode'
  >,
) {
  if (
    row.status !== 'FAILED' ||
    !isStalePublication({ status: 'FAILED', errorCode: row.errorCode }) ||
    row.pendingWrite ||
    row.leaseToken
  )
    return false
  const intent = publicationPayloadSchema.safeParse(row.payload)
  const confirmed = publicationPayloadSchema.safeParse(row.lastConfirmedPayload)
  if (
    !intent.success ||
    !confirmed.success ||
    intent.data.localWorkoutId !== row.localWorkoutId ||
    confirmed.data.localWorkoutId !== row.localWorkoutId ||
    publicationPayloadHash(intent.data) !== row.payloadHash
  )
    return false
  const confirmedHash = publicationPayloadHash(confirmed.data)
  return (
    confirmedHash === row.payloadHash ||
    (row.errorCode === 'OBSOLETE_BASELINE_VERIFIED' && !confirmed.data.cancelled) ||
    (!intent.data.cancelled &&
      confirmed.data.cancelled &&
      confirmedHash === publicationPayloadHash({ ...intent.data, cancelled: true }))
  )
}

export function confirmedPublicationPayload(
  row: Pick<
    WorkoutPublication,
    'lastConfirmedPayload' | 'payload' | 'status' | 'pendingWrite' | 'leaseToken'
  >,
): PublicationPayload | null {
  if (row.status === 'SUCCESS' && !row.pendingWrite && !row.leaseToken)
    return publicationPayloadSchema.parse(row.payload)
  if (row.lastConfirmedPayload != null)
    return publicationPayloadSchema.parse(row.lastConfirmedPayload)
  return null
}

export function publicationOperation(
  payload: PublicationPayload,
  baseline: PublicationPayload | null,
  prior: Pick<WorkoutPublication, 'payload' | 'operation'> | null,
) {
  if (payload.cancelled) return 'CANCEL' as const
  if (baseline) {
    if (baseline.cancelled) return 'CREATE' as const
    return baseline.schedule.localDate !== payload.schedule.localDate ||
      baseline.schedule.timeZone !== payload.schedule.timeZone
      ? ('RESCHEDULE' as const)
      : ('UPDATE' as const)
  }
  if (!prior) return 'CREATE' as const
  // Retry the original operation; queued intent is never a confirmed baseline.
  if (
    publicationPayloadHash(publicationPayloadSchema.parse(prior.payload)) ===
    publicationPayloadHash(payload)
  )
    return z.enum(['CREATE', 'UPDATE', 'RESCHEDULE', 'CANCEL']).parse(prior.operation)
  // A legacy unresolved receipt has no reconstructable before-state.
  return 'UPDATE' as const
}
