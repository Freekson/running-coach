import 'server-only'

import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { healthLocalDay } from '@/lib/health-history'
import { planConstraintDefaults } from '@/lib/plan-constraints'
import { runningBackgroundSchema } from '@/lib/goal-feasibility'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import {
  ownedIdWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { getPrismaClient } from '@/server/db/client'
import { assertGoalFeasible, feasibilityGoalFromRecord } from '@/server/goals/feasibility'
import { initialAssessmentPrescription } from './policy'
import { activityDayBoundary } from '@/server/activity/history'

const commandSchema = z.strictObject({
  goalId: z.uuid(),
  browserTimezone: z.string().optional(),
  continuousRunning: z.enum(['yes', 'no', 'unsure']).optional(),
  maxSessionMinutes: z.coerce.number().int().min(5).max(20).default(20),
})
const assessmentIdSchema = z.uuid()
const recordedSeconds = (value: bigint | null) =>
  value !== null && value > BigInt(0) && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value) / 1000
    : null

export class PrePlanAssessmentUnavailableError extends Error {}
export class PrePlanAssessmentConflictError extends Error {}

/** Creates exactly one stable publishable assessment for an owned Goal. */
export async function startPrePlanAssessment(owner: OwnerContext, raw: unknown, now = new Date()) {
  const userId = ownerId(owner)
  const input = commandSchema.parse(raw)
  const prisma = await getPrismaClient()
  return prisma.$transaction(async (tx) => {
    const goal = await tx.goal.findFirst({
      where: ownedIdWhere(owner, input.goalId),
    })
    if (!goal || goal.archived) throw new OwnedResourceNotFoundError()
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    const constraints = {
      ...planConstraintDefaults(profile, input.browserTimezone),
      maxSessionMinutes: input.maxSessionMinutes,
    }
    const feasibility = await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
      now,
      constraints,
      timezone: constraints.timezone,
      goalId: goal.id,
    })
    if (feasibility.assessment.assessmentRecommendation !== 'optional_easy_session')
      throw new PrePlanAssessmentUnavailableError(
        'Current evidence does not recommend an assessment.',
      )
    const runningBackground = runningBackgroundSchema.parse(feasibility.context.background)
    const existing = await tx.goalAssessment.findFirst({
      where: { userId, goalId: goal.id },
    })
    if (existing && !['CANCELED', 'SKIPPED'].includes(existing.status)) return existing
    const scheduledDate = healthLocalDay(now.toISOString(), constraints.timezone)
    const prescription = initialAssessmentPrescription(
      existing?.id ?? randomUUID(),
      scheduledDate,
      constraints,
      { runningBackground, continuousRunning: input.continuousRunning },
    )
    const data = {
      policyVersion: 'initial-assessment-v2' as const,
      status: 'PENDING' as const,
      scheduledDate: new Date(`${prescription.scheduledDate}T00:00:00.000Z`),
      timezone: constraints.timezone,
      definition: prescription.definition,
      continuousRunning: input.continuousRunning ?? null,
      activityId: null,
      result: Prisma.DbNull,
      effort: null,
      discomfort: null,
      stoppedEarly: null,
    }
    return existing
      ? tx.goalAssessment.update({ where: { id: existing.id, userId }, data })
      : tx.goalAssessment.create({ data: { ...data, userId, goalId: goal.id } })
  })
}

export async function getPrePlanAssessment(owner: OwnerContext, goalId: string) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(goalId)
  const prisma = await getPrismaClient()
  return prisma.goalAssessment.findFirst({
    where: { userId, goalId: id },
    include: { plan: { select: { id: true } } },
  })
}

export async function reschedulePrePlanAssessment(
  owner: OwnerContext,
  assessmentId: string,
  scheduledDate: string,
) {
  const userId = ownerId(owner)
  const parsedId = assessmentIdSchema.parse(assessmentId)
  const date = z.iso.date().parse(scheduledDate)
  const prisma = await getPrismaClient()
  const assessment = await prisma.goalAssessment.findFirst({
    where: { userId, id: parsedId, status: { in: ['PENDING', 'NO_DATA'] } },
  })
  if (!assessment) throw new PrePlanAssessmentConflictError()
  return prisma.goalAssessment.update({
    where: { userId_id: { userId, id: parsedId } },
    data: { scheduledDate: new Date(`${date}T00:00:00.000Z`), status: 'PENDING' },
  })
}

export async function skipPrePlanAssessment(owner: OwnerContext, assessmentId: string) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(assessmentId)
  const prisma = await getPrismaClient()
  const result = await prisma.goalAssessment.updateMany({
    where: { userId, id, status: { in: ['PENDING', 'NO_DATA'] } },
    data: { status: 'SKIPPED' },
  })
  if (!result.count) throw new PrePlanAssessmentConflictError()
}

/** Persists an explicit skip even when the athlete chose it before starting. */
export async function skipPrePlanAssessmentForGoal(
  owner: OwnerContext,
  goalId: string,
  browserTimezone?: string,
  now = new Date(),
) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(goalId)
  const prisma = await getPrismaClient()
  return prisma.$transaction(async (tx) => {
    const goal = await tx.goal.findFirst({ where: ownedIdWhere(owner, id) })
    if (!goal || goal.archived) throw new OwnedResourceNotFoundError()
    const existing = await tx.goalAssessment.findFirst({ where: { userId, goalId: id } })
    if (existing) {
      if (!['PENDING', 'NO_DATA', 'SKIPPED'].includes(existing.status))
        throw new PrePlanAssessmentConflictError()
      return tx.goalAssessment.update({
        where: { userId_id: { userId, id: existing.id } },
        data: { status: 'SKIPPED' },
      })
    }
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    const constraints = planConstraintDefaults(profile, browserTimezone)
    const date = healthLocalDay(now.toISOString(), constraints.timezone)
    const prescription = initialAssessmentPrescription(randomUUID(), date, constraints, {
      runningBackground: runningBackgroundSchema.parse(profile?.runningBackground ?? 'unknown'),
      continuousRunning: 'unsure',
    })
    return tx.goalAssessment.create({
      data: {
        id,
        userId,
        goalId: goal.id,
        policyVersion: 'initial-assessment-v2',
        status: 'SKIPPED',
        scheduledDate: new Date(`${prescription.scheduledDate}T00:00:00.000Z`),
        timezone: constraints.timezone,
        definition: prescription.definition,
        continuousRunning: null,
      },
    })
  })
}

export async function recordPrePlanAssessmentActivity(
  owner: OwnerContext,
  assessmentId: string,
  activityId: string,
  feedback: {
    effort?: 'easy' | 'comfortable' | 'hard'
    discomfort?: boolean
    stoppedEarly?: boolean
  } = {},
  now = new Date(),
) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(assessmentId)
  const activityKey = assessmentIdSchema.parse(activityId)
  const prisma = await getPrismaClient()
  return prisma.$transaction(async (tx) => {
    const assessment = await tx.goalAssessment.findFirst({
      where: { userId, id, status: { in: ['PENDING', 'NO_DATA'] } },
    })
    if (!assessment) throw new PrePlanAssessmentConflictError()
    const activity = await tx.activity.findFirst({
      where: {
        userId,
        id: activityKey,
        sourceProvider: 'GARMIN',
        sportType: 'RUNNING',
        plannedWorkout: null,
        goalAssessment: null,
      },
      include: { laps: { orderBy: { lapIndex: 'asc' }, take: 20 } },
    })
    if (!activity) throw new OwnedResourceNotFoundError()
    const assessmentStart = activityDayBoundary(
      assessment.scheduledDate.toISOString().slice(0, 10),
      assessment.timezone,
    )
    if (activity.startedAt < assessmentStart || activity.startedAt > now)
      throw new PrePlanAssessmentConflictError()
    const peers = await tx.activityDuplicateCandidate.findMany({
      where: {
        userId,
        OR: [{ firstActivityId: activity.id }, { secondActivityId: activity.id }],
      },
      select: { firstActivityId: true, secondActivityId: true },
    })
    const duplicateIds = peers.flatMap((peer) => [peer.firstActivityId, peer.secondActivityId])
    if (
      duplicateIds.length &&
      ((await tx.plannedWorkout.findFirst({
        where: { userId, completedActivityId: { in: duplicateIds } },
        select: { id: true },
      })) ||
        (await tx.goalAssessment.findFirst({
          where: { userId, activityId: { in: duplicateIds } },
          select: { id: true },
        })))
    )
      throw new PrePlanAssessmentConflictError()
    workoutDefinitionSchema.parse(assessment.definition)
    const durationMs = activity.totalMs ?? activity.elapsedMs
    const durationSeconds = recordedSeconds(durationMs)
    const rawDistanceMeters = activity.distanceMeters?.toNumber() ?? null
    const distanceMeters =
      rawDistanceMeters !== null && Number.isFinite(rawDistanceMeters) && rawDistanceMeters >= 0
        ? rawDistanceMeters
        : null
    if (
      (durationSeconds === null || durationSeconds <= 0) &&
      (distanceMeters === null || distanceMeters <= 0)
    ) {
      return tx.goalAssessment.update({
        where: { userId_id: { userId, id } },
        data: { status: 'NO_DATA' },
      })
    }
    const reliable =
      durationSeconds !== null &&
      durationSeconds > 0 &&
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
    const result = {
      activityId: activity.id,
      startedAt: activity.startedAt.toISOString(),
      source: 'GARMIN',
      durationSeconds,
      durationBasis: recordedSeconds(activity.totalMs)
        ? 'timer'
        : recordedSeconds(activity.elapsedMs)
          ? 'elapsed'
          : 'unavailable',
      elapsedDurationSeconds: recordedSeconds(activity.elapsedMs),
      movingDurationSeconds: recordedSeconds(activity.movingMs),
      distanceMeters,
      paceSecondsPerKm:
        reliable && distanceMeters ? durationSeconds! / (distanceMeters / 1000) : null,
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
        durationSeconds: recordedSeconds(lap.timerMs) ?? recordedSeconds(lap.elapsedMs),
        averageHrBpm:
          lap.avgHrBpm !== null && lap.avgHrBpm > 0 && lap.avgHrBpm <= 300 ? lap.avgHrBpm : null,
      })),
      reliability: reliable ? 'paired_observation' : 'partial_observation',
    }
    return tx.goalAssessment.update({
      where: { userId_id: { userId, id } },
      data: {
        activityId: activity.id,
        result,
        status: 'READY_TO_PLAN',
        effort: feedback.effort ?? null,
        discomfort: feedback.discomfort ?? null,
        stoppedEarly: feedback.stoppedEarly ?? null,
      },
    })
  })
}

export async function listPrePlanAssessmentActivities(owner: OwnerContext, assessmentId: string) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(assessmentId)
  const prisma = await getPrismaClient()
  const assessment = await prisma.goalAssessment.findFirst({ where: { userId, id } })
  if (!assessment) throw new OwnedResourceNotFoundError()
  return prisma.activity.findMany({
    where: {
      userId,
      sourceProvider: 'GARMIN',
      sportType: 'RUNNING',
      startedAt: {
        gte: activityDayBoundary(
          assessment.scheduledDate.toISOString().slice(0, 10),
          assessment.timezone,
        ),
        lte: new Date(),
      },
      plannedWorkout: null,
      goalAssessment: null,
    },
    select: {
      id: true,
      startedAt: true,
      activityTitle: true,
      distanceMeters: true,
      totalMs: true,
      elapsedMs: true,
    },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take: 30,
  })
}
