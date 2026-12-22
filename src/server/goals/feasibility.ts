import 'server-only'
import { Prisma, type Goal } from '@prisma/client'
import { z } from 'zod'
import { getPrismaClient } from '@/server/db/client'
import { ownerId, type OwnerContext } from '@/server/authorization/ownership'
import { healthLocalDay } from '@/lib/health-history'
import { goalTypeSchema, measurementWindowSchema } from '@/lib/goals'
import { resolveAthleteTimezone } from '@/lib/plan-constraints'
import {
  evaluateGoalFeasibility,
  evaluateRunningFitnessReadiness,
  isConfirmedNovice,
  runningBackgroundSchema,
  type FeasibilityContext,
  type FeasibilityGoal,
  type GoalFeasibility,
} from '@/lib/goal-feasibility'
import { estimateWorkout } from '@/lib/workout-estimate'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import { addHealthDays } from '@/lib/health-history'
import { readTrainingEvidence } from '@/server/plans/exchange/evidence'
import { readStoredActivityCoverage } from '@/server/plans/exchange/stored-context'
import { activityReadScope } from '@/server/activity/visibility'

export class GoalFeasibilityError extends Error {
  constructor(public readonly assessment: GoalFeasibility) {
    super(assessment.message)
  }
}

export function feasibilityGoalFromRecord(
  goal: Pick<
    Goal,
    'type' | 'distanceMeters' | 'targetTimeSeconds' | 'targetCount' | 'measurementWindow'
  >,
): FeasibilityGoal {
  return {
    type: goalTypeSchema.parse(goal.type),
    distanceMeters: goal.distanceMeters?.toNumber() ?? null,
    targetTimeSeconds: goal.targetTimeSeconds,
    targetCount: goal.targetCount,
    measurementWindow: measurementWindowSchema.nullable().parse(goal.measurementWindow),
  }
}

export async function readGoalFeasibilityContext(
  owner: OwnerContext,
  client?: Prisma.TransactionClient,
  options: {
    now?: Date
    background?: z.infer<typeof runningBackgroundSchema>
    fallbackBackground?: z.infer<typeof runningBackgroundSchema>
    draftId?: string
    goalId?: string
    constraints?: FeasibilityContext['constraints']
    timezone?: string
    browserTimezone?: string
  } = {},
): Promise<FeasibilityContext> {
  const userId = ownerId(owner)
  const tx = client ?? (await getPrismaClient())
  const profile = await tx.athleteProfile.findUnique({
    where: { userId },
    select: { runningBackground: true, preferredTimezone: true },
  })
  const timezone = resolveAthleteTimezone(
    options.timezone ?? profile?.preferredTimezone,
    options.browserTimezone,
  )
  const now = options.now ?? new Date()
  const coverage = await readStoredActivityCoverage(tx, owner, timezone, now)
  const scope = await activityReadScope(owner, tx)
  const [evidence, lastActivity] = await Promise.all([
    readTrainingEvidence(
      owner,
      { now, timezone, coverage, includeHeartRate: true, includeLaps: true },
      tx,
    ),
    tx.activity.findFirst({
      where: { AND: [scope, { startedAt: { lte: now } }] },
      select: { startedAt: true },
      orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
    }),
  ])
  const recent = evidence.recentRunSamples.filter(
    (run) => run.localDate >= evidence.recentTrainingSummary.rollingTotals[0].window.startDate,
  )
  const capacity = recent.filter(
    (run) =>
      run.distance.value !== null &&
      run.elapsedTime.value !== null &&
      run.elapsedTime.value > 0 &&
      run.distance.value / run.elapsedTime.value <= 15 &&
      !run.flags.includes('inconsistent_times'),
  )
  const total = evidence.recentTrainingSummary.rollingTotals[0]
  const fastest = recent
    .filter((run) => run.averagePace.value !== null)
    .sort((a, b) => a.averagePace.value! - b.averagePace.value!)[0]
  const fastestLap = recent
    .flatMap((run) => run.lapSamples ?? [])
    .filter((lap) => (lap.distance.value ?? 0) >= 1000 && lap.averagePace.value !== null)
    .sort((a, b) => a.averagePace.value! - b.averagePace.value!)[0]
  const savedReport = runningBackgroundSchema.safeParse(profile?.runningBackground)
  const savedBackground = savedReport.success ? savedReport.data : 'unknown'
  let fallbackBackground = options.fallbackBackground
  if (
    !savedReport.success &&
    fallbackBackground === undefined &&
    (options.draftId || options.goalId) &&
    options.background === undefined
  ) {
    const issued = await tx.planExchangeRequest.findFirst({
      where: {
        userId,
        ...(options.goalId ? { goalId: options.goalId } : { draftId: options.draftId }),
        // Privacy-redacted exports do not revoke an earlier explicit report.
        snapshot: {
          path: ['trainingContext', 'athleteReport', 'experience'],
          not: Prisma.AnyNull,
        },
      },
      orderBy: { issuanceSequence: 'desc' },
      select: { snapshot: true },
    })
    const report = z
      .object({
        trainingContext: z.object({
          athleteReport: z.object({ experience: runningBackgroundSchema }).optional(),
        }),
      })
      .safeParse(issued?.snapshot)
    if (report.success) fallbackBackground = report.data.trainingContext.athleteReport?.experience
  }
  return {
    today: healthLocalDay(now.toISOString(), timezone),
    background:
      options.background ??
      (savedReport.success ? savedBackground : (fallbackBackground ?? 'unknown')),
    ...(options.constraints ? { constraints: options.constraints } : {}),
    evidence: {
      coverage: coverage.status,
      recentRuns: capacity.length,
      recentWeeksWithRuns: new Set(
        capacity.map((run) => {
          const date = new Date(`${run.localDate}T00:00:00Z`)
          return addHealthDays(run.localDate, -((date.getUTCDay() + 6) % 7))
        }),
      ).size,
      daysSinceLastRecordedRun: evidence.daysSinceLastRecordedRun.value,
      daysSinceLastRecordedActivity: lastActivity
        ? Math.round(
            (Date.parse(healthLocalDay(now.toISOString(), timezone)) -
              Date.parse(healthLocalDay(lastActivity.startedAt.toISOString(), timezone))) /
              86400000,
          )
        : null,
      longestRunMeters: capacity.length
        ? Math.max(...capacity.map((run) => run.distance.value ?? 0))
        : null,
      weeklyDistanceMeters: total.distance.value === null ? null : total.distance.value / 4,
      weeklyRuns: total.completedSessions.value === null ? null : total.completedSessions.value / 4,
      fastestPaceSecondsPerKm: fastest?.averagePace.value ?? fastestLap?.averagePace.value ?? null,
      pairedHeartRateBpm: fastest ? fastest.averageHr.value : (fastestLap?.averageHr.value ?? null),
      lapCount: recent.reduce((n, run) => n + (run.lapSamples?.length ?? 0), 0),
      recentToOlderDistanceRatio: evidence.recentTrainingSummary.recentToOlderDistanceRatio.value,
    },
  }
}

export async function assertGoalFeasible(
  owner: OwnerContext,
  goal: FeasibilityGoal,
  tx: Prisma.TransactionClient,
  options: Parameters<typeof readGoalFeasibilityContext>[2] = {},
) {
  const context = await readGoalFeasibilityContext(owner, tx, options)
  const assessment = evaluateGoalFeasibility(goal, context)
  if (assessment.status === 'blocked') throw new GoalFeasibilityError(assessment)
  return { context, assessment }
}

export async function assessRunningFitness(
  owner: OwnerContext,
  tx: Prisma.TransactionClient,
  options: Parameters<typeof readGoalFeasibilityContext>[2] = {},
) {
  const context = await readGoalFeasibilityContext(owner, tx, options)
  return { context, assessment: evaluateRunningFitnessReadiness(context) }
}

export function assertFeasibleProgression(
  feasibility: { context: FeasibilityContext; assessment: GoalFeasibility },
  workouts: readonly {
    scheduledDate: string
    definition: WorkoutDefinition
    cancelled?: boolean
  }[],
  options: { includeToday?: boolean } = {},
) {
  if (
    !isConfirmedNovice(feasibility.context) ||
    ((feasibility.context.evidence.longestRunMeters ?? 0) >= 10000 &&
      feasibility.context.evidence.recentRuns >= 3)
  )
    return
  const weekly = new Map<string, number>()
  for (const workout of workouts) {
    if (
      workout.definition.sport !== 'RUNNING' ||
      workout.cancelled ||
      workout.scheduledDate < feasibility.context.today ||
      (!options.includeToday && workout.scheduledDate === feasibility.context.today)
    )
      continue
    const distance = estimateWorkout(workout.definition).distanceMeters.min
    const weekday = new Date(`${workout.scheduledDate}T00:00:00Z`).getUTCDay()
    const week = addHealthDays(workout.scheduledDate, -((weekday + 6) % 7))
    weekly.set(week, (weekly.get(week) ?? 0) + distance)
    if (distance > 10000 || weekly.get(week)! > 30000)
      throw new GoalFeasibilityError({
        ...feasibility.assessment,
        status: 'blocked',
        assessmentRecommendation: 'revise_goal_first',
        reasons: ['beginner_plan_load'],
        message:
          'The proposed workouts exceed the supported starter workload. Use short run–walk sessions and gradual progression, below the generous upper limits of 10 km per session and 30 km per week.',
      })
  }
}
