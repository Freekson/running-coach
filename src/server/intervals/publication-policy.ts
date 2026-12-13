import 'server-only'

import { healthLocalDay } from '@/lib/health-history'
import type { PublicationUnavailableReason } from '@/lib/workout-publication'

type PublicationEligibilityInput = {
  localDate: string
  timeZone: string
  completed: boolean
  locked: boolean
  cancelled: boolean
  now: Date
}

/** Shared by each approved workout source before the outbox accepts a new prescription. */
export function publicationUnavailableReason({
  localDate,
  timeZone,
  completed,
  locked,
  cancelled,
  now,
}: PublicationEligibilityInput): PublicationUnavailableReason | null {
  if (completed) return 'COMPLETED'
  if (locked) return 'LOCKED'
  // Cancellation tombstones remain actionable after their scheduled day.
  if (cancelled) return null
  const today = healthLocalDay(now.toISOString(), timeZone)
  return localDate < today ? 'PAST' : null
}
