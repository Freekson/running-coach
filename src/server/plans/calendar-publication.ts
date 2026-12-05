import 'server-only'
import type { WorkoutPublication } from '@prisma/client'

export function calendarPublicationState(
  receipt:
    | Pick<
        WorkoutPublication,
        | 'status'
        | 'remoteEventId'
        | 'publishedAt'
        | 'lastConfirmedPayload'
        | 'pendingWrite'
        | 'leaseToken'
      >
    | null
    | undefined,
) {
  if (!receipt) return { cancellationRequired: false, recoveryRequired: false }
  const recoveryRequired =
    !!receipt.pendingWrite ||
    !!receipt.leaseToken ||
    ['RUNNING', 'UNCERTAIN'].includes(receipt.status)
  const cancellationRequired =
    recoveryRequired ||
    (receipt.status !== 'CANCELLED' &&
      (receipt.remoteEventId != null ||
        !!receipt.publishedAt ||
        !!receipt.lastConfirmedPayload ||
        receipt.status === 'PUBLISHED'))
  return { cancellationRequired, recoveryRequired }
}
