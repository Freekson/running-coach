import 'server-only'
import type { Activity, ActivityLap, Prisma } from '@prisma/client'
import { activityReadScope } from '@/server/activity/visibility'
import type { OwnerContext } from '@/server/authorization/ownership'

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
    distanceMeters / durationSeconds <= 15 &&
    !(
      activity.movingMs !== null &&
      activity.elapsedMs !== null &&
      activity.movingMs > activity.elapsedMs
    ) &&
    !(
      activity.totalMs !== null &&
      activity.elapsedMs !== null &&
      activity.totalMs > activity.elapsedMs
    )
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

/** Rebuild from the visible current activity, so late Garmin enrichment is reflected. */
export async function readPrePlanObservation(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  activityId: string | null,
) {
  if (!activityId) return null
  const scope = await activityReadScope(owner, tx)
  const activity = await tx.activity.findFirst({
    where: { AND: [scope, { id: activityId, sourceProvider: 'GARMIN', sportType: 'RUNNING' }] },
    include: { laps: { orderBy: { lapIndex: 'asc' }, take: 20 } },
  })
  return activity ? prePlanObservation(activity) : null
}
