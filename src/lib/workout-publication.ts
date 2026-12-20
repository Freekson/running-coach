import { z } from 'zod'

export const publicationStatusSchema = z.enum([
  'QUEUED',
  'RUNNING',
  'PUBLISHED',
  'CANCELLED',
  'FAILED',
  'UNCERTAIN',
  'SUPERSEDED',
])
export type PublicationStatus = z.infer<typeof publicationStatusSchema>
export type PublicationUnavailableReason = 'COMPLETED' | 'LOCKED' | 'PAST'

export function publicationStatusAt(
  row: { status: string; leaseExpiresAt: Date | null },
  now = new Date(),
): PublicationStatus {
  return publicationStatusSchema.parse(
    row.status === 'RUNNING' && row.leaseExpiresAt && row.leaseExpiresAt <= now
      ? 'UNCERTAIN'
      : row.status,
  )
}

// Browser-safe copy for the RUN-33/38 publication controls. Provider acceptance
// and prescription verification never establish downstream watch receipt.
export const publicationStatusLabels: Record<PublicationStatus, string> = {
  QUEUED: 'Queued for publication',
  RUNNING: 'Publishing to Intervals.icu',
  PUBLISHED: 'Published to Intervals.icu',
  CANCELLED: 'Cancelled in Intervals.icu',
  FAILED: 'Publication failed · approved local workout preserved',
  UNCERTAIN: 'Publication outcome uncertain · retry to reconcile',
  SUPERSEDED: 'Publication intent superseded · review the current approved plan',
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
