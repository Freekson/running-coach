import { z } from 'zod'

export const publicationStatusSchema = z.enum(['PENDING', 'RUNNING', 'SUCCESS', 'FAILED'])
export type PublicationStatus = z.infer<typeof publicationStatusSchema>
export type PublicationUnavailableReason = 'COMPLETED' | 'LOCKED' | 'PAST'

export function publicationStatusAt(
  row: { status: string; leaseExpiresAt: Date | null },
  now = new Date(),
): PublicationStatus {
  return publicationStatusSchema.parse(
    row.status === 'RUNNING' && row.leaseExpiresAt && row.leaseExpiresAt <= now
      ? 'FAILED'
      : row.status,
  )
}

// Browser-safe copy for the RUN-33/38 publication controls. Provider acceptance
// and prescription verification never establish downstream watch receipt.
export const publicationStatusLabels: Record<PublicationStatus, string> = {
  PENDING: 'Pending publication',
  RUNNING: 'Publishing to Intervals.icu',
  SUCCESS: 'Synced with Intervals.icu',
  FAILED: 'Publication failed · approved local workout preserved',
}

export function publicationStatusLabel(status: PublicationStatus, operation?: string) {
  if (status === 'SUCCESS' && operation === 'CANCEL') return 'Removed from Intervals.icu'
  if (status === 'SUCCESS' && operation) return 'Published to Intervals.icu'
  return publicationStatusLabels[status]
}

export function isStalePublication(result: { status: string; errorCode: string | null }) {
  return (
    result.status === 'FAILED' &&
    (result.errorCode === 'OBSOLETE_INTENT' || result.errorCode === 'OBSOLETE_BASELINE_VERIFIED')
  )
}

export const publicationSummarySchema = z.strictObject({
  id: z.uuid(),
  localWorkoutId: z.uuid(),
  approvedRevisionId: z.uuid(),
  publishRevision: z.number().int().positive(),
  operation: z.enum(['CREATE', 'UPDATE', 'RESCHEDULE', 'CANCEL']),
  status: publicationStatusSchema,
  remoteEventId: z.number().int().positive().nullable(),
  attemptCount: z.number().int().nonnegative(),
  errorCode: z.string().max(48).nullable(),
  publishedAt: z.iso.datetime().nullable(),
  garminConnect: z.literal('UNVERIFIED'),
  watch: z.literal('UNVERIFIED'),
})
export type PublicationSummary = z.infer<typeof publicationSummarySchema>
