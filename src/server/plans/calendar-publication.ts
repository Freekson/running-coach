import 'server-only'
import type { WorkoutPublication } from '@prisma/client'

export function calendarPublicationState(
  receipt:
    | Pick<
        WorkoutPublication,
        | 'status'
        | 'operation'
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
    !!receipt.pendingWrite || !!receipt.leaseToken || receipt.status === 'RUNNING'
  const cancellationRequired =
    recoveryRequired ||
    (!(receipt.status === 'SUCCESS' && receipt.operation === 'CANCEL') &&
      (receipt.remoteEventId != null ||
        !!receipt.publishedAt ||
        !!receipt.lastConfirmedPayload ||
        (receipt.status === 'SUCCESS' && receipt.operation !== 'CANCEL')))
  return { cancellationRequired, recoveryRequired }
}
