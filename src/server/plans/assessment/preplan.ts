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
import { activityReadScope } from '@/server/activity/visibility'
import { prePlanObservation, readPrePlanObservation } from './preplan-observation'
import { assertSkippedAssessmentPublicationSettled } from './skipped-publication'
import { activityDuplicateGroup } from '@/server/activity/duplicate-group'
import { planTransaction } from '../transaction'

const commandSchema = z.strictObject({
  goalId: z.uuid(),
  browserTimezone: z.string().optional(),
  continuousRunning: z.enum(['yes', 'no', 'unsure']).optional(),
  maxSessionMinutes: z.coerce.number().int().min(5).max(20).default(20),
})
const assessmentIdSchema = z.uuid()
async function lockAssessment(tx: Prisma.TransactionClient, userId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM goal_assessments WHERE user_id = ${userId}::uuid AND id = ${id}::uuid FOR UPDATE`
}

export class PrePlanAssessmentUnavailableError extends Error {}
export class PrePlanAssessmentConflictError extends Error {}

/** Creates exactly one stable publishable assessment for an owned Goal. */
export async function startPrePlanAssessment(owner: OwnerContext, raw: unknown, now = new Date()) {
  const userId = ownerId(owner)
  const input = commandSchema.parse(raw)
  const prisma = await getPrismaClient()
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${userId}::uuid AND id = ${input.goalId}::uuid FOR UPDATE`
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
    if (existing?.status === 'SKIPPED')
      await assertSkippedAssessmentPublicationSettled(tx, owner, goal.id)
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
  const assessment = await prisma.goalAssessment.findFirst({
    where: { userId, goalId: id },
    include: { plan: { select: { id: true } } },
  })
  if (!assessment) return null
  const result = await readPrePlanObservation(prisma, owner, assessment.activityId)
  return { ...assessment, result }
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
  return prisma.$transaction(async (tx) => {
    await lockAssessment(tx, userId, parsedId)
    const assessment = await tx.goalAssessment.findFirst({
      where: {
        userId,
        id: parsedId,
        status: { in: ['PENDING', 'NO_DATA'] },
        goal: { archived: false },
      },
    })
    if (!assessment || date < healthLocalDay(new Date().toISOString(), assessment.timezone))
      throw new PrePlanAssessmentConflictError()
    return tx.goalAssessment.update({
      where: { userId_id: { userId, id: parsedId } },
      data: { scheduledDate: new Date(`${date}T00:00:00.000Z`), status: 'PENDING' },
    })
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
    await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${userId}::uuid AND id = ${id}::uuid FOR UPDATE`
    const goal = await tx.goal.findFirst({ where: ownedIdWhere(owner, id) })
    if (!goal || goal.archived) throw new OwnedResourceNotFoundError()
    const existing = await tx.goalAssessment.findFirst({ where: { userId, goalId: id } })
    if (existing) {
      await lockAssessment(tx, userId, existing.id)
      const current = await tx.goalAssessment.findFirst({ where: { userId, id: existing.id } })
      if (!current || !['PENDING', 'NO_DATA', 'SKIPPED'].includes(current.status))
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
  return planTransaction(async (tx) => {
    await lockAssessment(tx, userId, id)
    const assessment = await tx.goalAssessment.findFirst({
      where: { userId, id, status: { in: ['PENDING', 'NO_DATA'] }, goal: { archived: false } },
    })
    if (!assessment) throw new PrePlanAssessmentConflictError()
    const scope = await activityReadScope(owner, tx)
    const activity = await tx.activity.findFirst({
      where: {
        AND: [
          scope,
          {
            id: activityKey,
            sourceProvider: 'GARMIN',
            sportType: 'RUNNING',
            plannedWorkout: null,
            goalAssessment: null,
          },
        ],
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
    const duplicateIds = await activityDuplicateGroup(tx, owner, activity.id)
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
    const result = prePlanObservation(activity)
    if (
      (result.durationSeconds === null || result.durationSeconds <= 0) &&
      (result.distanceMeters === null || result.distanceMeters <= 0)
    ) {
      return tx.goalAssessment.update({
        where: { userId_id: { userId, id } },
        data: { status: 'NO_DATA' },
      })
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
  const scope = await activityReadScope(owner, prisma)
  return prisma.activity.findMany({
    where: {
      AND: [
        scope,
        {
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
      ],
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
