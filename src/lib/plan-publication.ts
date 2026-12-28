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

export type PlanPublicationStatus =
  | 'Publication status needs checking'
  | 'Retry needed'
  | 'Publication pending'
  | 'Changes pending'
  | 'Partially published'
  | 'Published to Intervals.icu'
  | 'Publication in progress'
  | 'Not published'

export function planPublicationStatus(preview: RevisionPublicationPreview): PlanPublicationStatus {
  const { changes } = preview
  if (changes.some((change) => change.recovery)) return 'Publication status needs checking'
  if (changes.some((change) => change.status === 'FAILED')) return 'Retry needed'
  if (changes.some((change) => change.status === 'RUNNING')) return 'Publication in progress'
  if (changes.some((change) => change.status === 'PENDING')) return 'Publication pending'
  if (changes.some((change) => change.operation !== 'CREATE')) return 'Changes pending'

  const workouts = preview.workouts.filter(
    (workout) => !workout.cancelled && !workout.unavailableReason,
  )
  const published = workouts.filter(
    (workout) =>
      workout.status === 'SUCCESS' &&
      workout.operation !== 'CANCEL' &&
      !workout.fromEarlierRevision,
  ).length
  if (published && published < workouts.length) return 'Partially published'
  if (published && changes.length) return 'Changes pending'
  if (published) return 'Published to Intervals.icu'
  return 'Not published'
}
