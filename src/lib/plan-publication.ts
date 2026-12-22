import { z } from 'zod'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import type { RefreshDiff } from './plan-import'
import type { PublicationStatus, PublicationUnavailableReason } from './workout-publication'
import { intervalsPaceConsentSchema } from './intervals-pace-consent'

export const revisionPublicationSchema = z.strictObject({
  planId: planUuidSchema,
  expectedRevisionId: planUuidSchema,
})
export const sendRevisionPublicationSchema = revisionPublicationSchema.extend({
  workoutId: planUuidSchema,
  reviewToken: z.string().regex(/^[a-f0-9]{64}$/),
  confirm: z.literal(true),
  paceConsent: intervalsPaceConsentSchema.optional(),
})
export type RevisionPublicationPreview = {
  planId: string
  revisionId: string
  workouts: {
    workoutId: string
    name: string
    scheduledDate: string
    cancelled: boolean
    status: PublicationStatus | null
    operation?: 'CREATE' | 'UPDATE' | 'RESCHEDULE' | 'CANCEL' | null
    fromEarlierRevision: boolean
    errorCode: string | null
    unavailableReason: PublicationUnavailableReason | null
  }[]
  changes: (RefreshDiff & {
    operation: 'CREATE' | 'UPDATE' | 'RESCHEDULE' | 'CANCEL'
    reviewToken: string
    expectedPublishRevision: number
    status: PublicationStatus | null
    baselineStatus: 'confirmed' | 'not_published' | 'unknown'
    remoteStateUncertain: boolean
    recovery?: { publicationId: string; publishRevision: number }
    recoveryOnly?: true
  })[]
}
