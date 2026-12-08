import 'server-only'

import type { Prisma } from '@prisma/client'
import type { GoalRecord } from '@/lib/goals'
import type { GoalProgress, GoalWithProgress } from '@/lib/goal-progress'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { resolveAthleteTimezone, timezoneSchema } from '@/lib/plan-constraints'
import { ownerId, type OwnerContext } from '@/server/authorization/ownership'
import { activityReadScope } from '@/server/activity/visibility'
import { activityDayBoundary } from '@/server/activity/history'
import { recordedActivitySurface } from '@/server/activity/surface'
import { getPrismaClient } from '@/server/db/client'

export type GoalActivity = {
  id: string
  startedAt: Date
  sportType: string
  surfaceType: string | null
  distanceMeters: number | null
  elapsedSeconds: number | null
  elevationGainM: number | null
}

function trackingStart(goal: GoalRecord): Date | null {
  const start = goal.measurementStartedAt ? new Date(goal.measurementStartedAt) : null
  return start && Number.isFinite(start.getTime()) ? start : null
}

function goalWindow(goal: GoalRecord, today: string, timezone: string) {
  const through = today
  let from: string | null = null
  if (goal.measurementWindow === 'WEEK') {
    const weekday = new Date(`${through}T00:00:00Z`).getUTCDay()
    from = addHealthDays(through, -((weekday + 6) % 7))
  } else if (goal.measurementWindow === 'MONTH') from = `${through.slice(0, 7)}-01`
  else if (goal.measurementWindow === 'YEAR') from = `${through.slice(0, 4)}-01-01`
  const start = trackingStart(goal)
  if (!start) return { from: null, through }
  const anchor = healthLocalDay(start.toISOString(), timezone)
  if (goal.type === 'CONSISTENCY') {
    const weekday = new Date(`${anchor}T00:00:00Z`).getUTCDay()
    from = addHealthDays(anchor, (8 - weekday) % 7)
  } else from = from && from > anchor ? from : anchor
  return { from, through }
}

function prepareActivities(activities: readonly GoalActivity[], timezone: string, now: Date) {
  // Reuse one formatter, and calculate each activity date once for the entire goals list.
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const seen = new Set<string>()
  return activities
    .filter((activity) => {
      if (seen.has(activity.id)) return false
      seen.add(activity.id)
      return activity.sportType === 'RUNNING' && activity.startedAt <= now
    })
    .map((activity) => {
      const parts = formatter.formatToParts(activity.startedAt)
      const part = (type: string) => parts.find((entry) => entry.type === type)?.value
      return { ...activity, date: `${part('year')}-${part('month')}-${part('day')}` }
    })
}

function completionPercent(value: number, target: number, precision: number) {
  if (value >= target) return 100
  // Stored millimeters / centimeters are integers; divide after multiplication, not before.
  return Math.floor((Math.round(value * precision) * 100) / Math.round(target * precision))
}

function calculatePreparedProgress(
  goal: GoalRecord,
  activities: ReturnType<typeof prepareActivities>,
  timezone: string,
  today: string,
): GoalProgress {
  const { from, through } = goalWindow(goal, today, timezone)
  const start = trackingStart(goal)
  let distanceMeters = 0
  let elevationGainM = 0
  let runCount = 0
  let surfaceUnknownRunCount = 0
  let bestTimeSeconds: number | null = null
  let completed = false
  const weeklyRuns = new Map<string, Set<string>>()
  for (const activity of activities) {
    // Missing legacy evidence must never imply success. Compare actual UTC instants,
    // including for Monday/same-day runs and historical-period Plan evaluation.
    if (!start || activity.startedAt < start) continue
    if (activity.date > through || (from !== null && activity.date < from)) continue
    if (goal.surface !== 'ANY' && activity.surfaceType !== goal.surface) {
      if (activity.surfaceType === null) surfaceUnknownRunCount++
      continue
    }
    if (
      goal.type === 'CONSISTENCY' &&
      (!(activity.distanceMeters && activity.distanceMeters > 0) ||
        !(activity.elapsedSeconds && activity.elapsedSeconds > 0))
    )
      continue
    runCount++
    const weekday = new Date(`${activity.date}T00:00:00Z`).getUTCDay()
    const week = addHealthDays(activity.date, -((weekday + 6) % 7))
    const dates = weeklyRuns.get(week) ?? new Set<string>()
    dates.add(activity.date)
    weeklyRuns.set(week, dates)
    distanceMeters += activity.distanceMeters ?? 0
    elevationGainM += activity.elevationGainM ?? 0
    const enoughElevation =
      !goal.elevationGainM ||
      (activity.elevationGainM !== null && activity.elevationGainM >= goal.elevationGainM)
    if (activity.distanceMeters === null || !enoughElevation) continue
    if (goal.type === 'COMPLETION' && activity.distanceMeters >= goal.distanceMeters!)
      completed = true
    // Shorter runs cannot establish the result. Slightly longer whole runs qualify
    // conservatively without estimating splits or scaling pace.
    if (
      goal.type === 'PERFORMANCE' &&
      activity.distanceMeters >= goal.distanceMeters! &&
      activity.distanceMeters <= goal.distanceMeters! * 1.01 &&
      activity.elapsedSeconds !== null &&
      activity.elapsedSeconds > 0
    )
      bestTimeSeconds = Math.min(bestTimeSeconds ?? Infinity, activity.elapsedSeconds)
  }
  distanceMeters = Math.round(distanceMeters * 1000) / 1000
  elevationGainM = Math.round(elevationGainM * 100) / 100
  // Only complete, consecutive anchored weeks count; multiple runs on one day count once.
  let successfulWeeks = 0
  if (
    goal.type === 'CONSISTENCY' &&
    from &&
    goal.durationWeeks !== null &&
    !goal.needsMeasurementRepair &&
    goal.measurementWindow === 'WEEK' &&
    goal.targetCount !== null &&
    goal.targetCount <= 7
  ) {
    const weeks = goal.durationWeeks
    for (let start = from; addHealthDays(start, 7) <= today; start = addHealthDays(start, 7)) {
      successfulWeeks =
        (weeklyRuns.get(start)?.size ?? 0) >= (goal.targetCount ?? 1) ? successfulWeeks + 1 : 0
      if (successfulWeeks >= weeks) break
    }
  }
  const percent =
    goal.type === 'VOLUME'
      ? Math.min(
          completionPercent(distanceMeters, goal.distanceMeters!, 1000),
          goal.elevationGainM ? completionPercent(elevationGainM, goal.elevationGainM, 100) : 100,
        )
      : goal.type === 'CONSISTENCY'
        ? goal.durationWeeks === null || goal.needsMeasurementRepair
          ? 0
          : completionPercent(successfulWeeks, goal.durationWeeks, 1)
        : null
  const achieved =
    percent !== null
      ? percent === 100
      : goal.type === 'COMPLETION'
        ? completed
        : goal.targetTimeSeconds !== null &&
          bestTimeSeconds !== null &&
          bestTimeSeconds <= goal.targetTimeSeconds
  return {
    status: goal.archived ? 'ARCHIVED' : achieved ? 'ACHIEVED' : 'ACTIVE',
    timezone,
    from,
    through,
    daysRemaining: null,
    distanceMeters,
    elevationGainM,
    runCount,
    ...(goal.type === 'CONSISTENCY' ? { completedWeeks: successfulWeeks } : {}),
    surfaceUnknownRunCount,
    bestTimeSeconds,
    percent,
    achieved,
    planCoverage: 'UNAVAILABLE',
  }
}

type ProgressOptions = { includePastVolumePeriods?: boolean }
type ReadProgressOptions = ProgressOptions & { measurementTimezone?: string }

function measuredProgress(
  goal: GoalRecord,
  activities: ReturnType<typeof prepareActivities>,
  timezone: string,
  today: string,
  options: ProgressOptions,
) {
  const current = calculatePreparedProgress(goal, activities, timezone, today)
  if (goal.type !== 'VOLUME' || !options.includePastVolumePeriods || current.achieved)
    return current
  const periods = new Map<string, typeof activities>()
  for (const activity of activities) {
    const { from } = goalWindow(goal, activity.date, timezone)
    if (!from || activity.date < from) continue
    const period = periods.get(from) ?? []
    period.push(activity)
    periods.set(from, period)
  }
  for (const period of periods.values()) {
    const through = period.reduce(
      (last, activity) => (activity.date > last ? activity.date : last),
      period[0].date,
    )
    const progress = calculatePreparedProgress(goal, period, timezone, through)
    if (progress.achieved) return progress
  }
  return current
}

export function calculateGoalProgress(
  goal: GoalRecord,
  activities: readonly GoalActivity[],
  timezone: string,
  now: Date,
  options: ProgressOptions = {},
): GoalProgress {
  return measuredProgress(
    goal,
    prepareActivities(activities, timezone, now),
    timezone,
    healthLocalDay(now.toISOString(), timezone),
    options,
  )
}

/** Callers load goals using the same verified owner; client goal definitions are never accepted. */
export async function withGoalProgress(
  owner: OwnerContext,
  goals: readonly GoalRecord[],
  now = new Date(),
  client?: Prisma.TransactionClient,
  browserTimezone?: string,
  options: ReadProgressOptions = {},
): Promise<GoalWithProgress[]> {
  const userId = ownerId(owner)
  if (!goals.length) return []
  const prisma = client ?? (await getPrismaClient())
  const [profile, scope] = await Promise.all([
    prisma.athleteProfile.findUnique({ where: { userId }, select: { preferredTimezone: true } }),
    activityReadScope(owner, prisma),
  ])
  const timezone =
    options.measurementTimezone !== undefined
      ? timezoneSchema.parse(options.measurementTimezone)
      : resolveAthleteTimezone(profile?.preferredTimezone, browserTimezone)
  const today = healthLocalDay(now.toISOString(), timezone)
  const starts = goals.map((goal) => {
    const start = trackingStart(goal)
    if (!start) return now
    if (goal.type === 'COMPLETION' || goal.type === 'PERFORMANCE') return start
    if (goal.type === 'VOLUME' && options.includePastVolumePeriods) return start
    const { from } = goalWindow(goal, today, timezone)
    const calendarStart = from ? activityDayBoundary(from, timezone) : start
    return calendarStart > start ? calendarStart : start
  })
  const from = new Date(Math.min(...starts.map((start) => start.getTime())))
  const rows = await prisma.activity.findMany({
    where: {
      AND: [
        scope,
        {
          sportType: 'RUNNING',
          startedAt: {
            gte: from,
            lte: now,
          },
          duplicateCandidatesAsFirst: { none: { userId } },
          duplicateCandidatesAsSecond: { none: { userId } },
        },
      ],
    },
    select: {
      id: true,
      startedAt: true,
      sportType: true,
      surfaceType: true,
      sourceProvider: true,
      sourceSportType: true,
      distanceMeters: true,
      elapsedMs: true,
      elevationGainMeters: true,
    },
  })
  const activities = prepareActivities(
    rows.map((row): GoalActivity => ({
      id: row.id,
      startedAt: row.startedAt,
      sportType: row.sportType,
      // Recognize recorded subtypes on legacy rows without rewriting stored data.
      surfaceType: recordedActivitySurface(row),
      distanceMeters: row.distanceMeters?.toNumber() ?? null,
      elapsedSeconds:
        row.elapsedMs !== null && row.elapsedMs > 0 && row.elapsedMs <= Number.MAX_SAFE_INTEGER
          ? Number(row.elapsedMs) / 1000
          : null,
      elevationGainM: row.elevationGainMeters?.toNumber() ?? null,
    })),
    timezone,
    now,
  )
  return goals.map((goal) => ({
    ...goal,
    progress: measuredProgress(goal, activities, timezone, today, options),
  }))
}
