import 'server-only'
import type { Activity, ActivityLap, Prisma } from '@prisma/client'
import { activityReadScope } from '@/server/activity/visibility'
import type { OwnerContext } from '@/server/authorization/ownership'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'

const seconds = (value: bigint | null) =>
  value !== null && value > BigInt(0) && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value) / 1000
    : null

type AssessmentActivity = Pick<
  Activity,
  | 'id'
  | 'startedAt'
  | 'totalMs'
  | 'elapsedMs'
  | 'movingMs'
  | 'distanceMeters'
  | 'avgHrBpm'
  | 'maxHrBpm'
> & {
  laps: Pick<ActivityLap, 'lapIndex' | 'distanceMeters' | 'timerMs' | 'elapsedMs' | 'avgHrBpm'>[]
}

/** Missing measurements are allowed; contradictory recorded measurements are not. */
export function hasConflictingPrePlanMetrics(activity: AssessmentActivity): boolean {
  const duration = seconds(activity.totalMs) ?? seconds(activity.elapsedMs)
  const distance = activity.distanceMeters?.toNumber() ?? null
  return (
    (activity.movingMs !== null &&
      activity.elapsedMs !== null &&
      activity.movingMs > activity.elapsedMs) ||
    (activity.totalMs !== null &&
      activity.elapsedMs !== null &&
      activity.totalMs > activity.elapsedMs) ||
    (duration !== null &&
      distance !== null &&
      Number.isFinite(distance) &&
      distance > 0 &&
      distance / duration > 15)
  )
}

export function prePlanObservation(activity: AssessmentActivity) {
  const timer = seconds(activity.totalMs)
  const elapsed = seconds(activity.elapsedMs)
  const durationSeconds = timer ?? elapsed
  const rawDistance = activity.distanceMeters?.toNumber() ?? null
  const distanceMeters =
    rawDistance !== null && Number.isFinite(rawDistance) && rawDistance >= 0 ? rawDistance : null
  const reliable =
    durationSeconds !== null &&
    distanceMeters !== null &&
    distanceMeters > 0 &&
    !hasConflictingPrePlanMetrics(activity)
  return {
    activityId: activity.id,
    startedAt: activity.startedAt.toISOString(),
    source: 'GARMIN' as const,
    durationSeconds,
    durationBasis:
      timer !== null
        ? ('timer' as const)
        : elapsed !== null
          ? ('elapsed' as const)
          : ('unavailable' as const),
    elapsedDurationSeconds: elapsed,
    movingDurationSeconds: seconds(activity.movingMs),
    distanceMeters,
    paceSecondsPerKm:
      reliable && durationSeconds !== null && distanceMeters
        ? durationSeconds / (distanceMeters / 1000)
        : null,
    averageHrBpm:
      activity.avgHrBpm !== null && activity.avgHrBpm > 0 && activity.avgHrBpm <= 300
        ? activity.avgHrBpm
        : null,
    maxHrBpm:
      activity.maxHrBpm !== null && activity.maxHrBpm > 0 && activity.maxHrBpm <= 300
        ? activity.maxHrBpm
        : null,
    splits: activity.laps.map((lap) => ({
      index: lap.lapIndex,
      distanceMeters:
        lap.distanceMeters &&
        Number.isFinite(lap.distanceMeters.toNumber()) &&
        lap.distanceMeters.toNumber() >= 0
          ? lap.distanceMeters.toNumber()
          : null,
      durationSeconds: seconds(lap.timerMs) ?? seconds(lap.elapsedMs),
      averageHrBpm:
        lap.avgHrBpm !== null && lap.avgHrBpm > 0 && lap.avgHrBpm <= 300 ? lap.avgHrBpm : null,
    })),
    reliability: reliable ? ('paired_observation' as const) : ('partial_observation' as const),
  }
}

/** Only the current athlete's visible Garmin activity can supply assessment data. */
export async function readPrePlanActivity(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  activityId: string | null,
) {
  if (!activityId) return null
  const scope = await activityReadScope(owner, tx)
  return tx.activity.findFirst({
    where: { AND: [scope, { id: activityId, sourceProvider: 'GARMIN', sportType: 'RUNNING' }] },
    include: { laps: { orderBy: { lapIndex: 'asc' }, take: 20 } },
  })
}

export function usablePrePlanObservation(activity: AssessmentActivity | null) {
  if (!activity || hasConflictingPrePlanMetrics(activity)) return null
  const observation = prePlanObservation(activity)
  return observation.durationSeconds || observation.distanceMeters ? observation : null
}

/** A recorded assessment for a previous plan is current for the same 14-day window as training evidence. */
export function isCurrentPrePlanObservation(
  observation: ReturnType<typeof prePlanObservation> | null,
  timezone: string,
  now = new Date(),
) {
  if (!observation) return false
  const today = healthLocalDay(now.toISOString(), timezone)
  const day = healthLocalDay(observation.startedAt, timezone)
  return day >= addHealthDays(today, -14) && day <= today
}

/** Rebuild from the visible current activity, so late Garmin enrichment is reflected. */
export async function readPrePlanObservation(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  activityId: string | null,
) {
  return usablePrePlanObservation(await readPrePlanActivity(tx, owner, activityId))
}

/** Project exactly the assessment measurements included in an exchange request. */
export function projectPrePlanObservation(
  observation: ReturnType<typeof prePlanObservation> | null,
  consent: { recordedActivityMetrics: boolean; activityHeartRate: boolean; recordedLaps: boolean },
) {
  if (!observation || !consent.recordedActivityMetrics) return undefined
  return {
    activityId: observation.activityId,
    startedAt: observation.startedAt,
    durationSeconds: observation.durationSeconds,
    durationBasis: observation.durationBasis,
    elapsedDurationSeconds: observation.elapsedDurationSeconds,
    movingDurationSeconds: observation.movingDurationSeconds,
    distanceMeters: observation.distanceMeters,
    paceSecondsPerKm: observation.paceSecondsPerKm,
    averageHrBpm: consent.activityHeartRate ? observation.averageHrBpm : null,
    maxHrBpm: consent.activityHeartRate ? observation.maxHrBpm : null,
    reliability: observation.reliability,
    ...(consent.recordedLaps
      ? {
          splits: observation.splits.map((split) => ({
            ...split,
            averageHrBpm: consent.activityHeartRate ? split.averageHrBpm : null,
          })),
        }
      : {}),
  }
}
