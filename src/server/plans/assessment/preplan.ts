import 'server-only'

import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { healthLocalDay } from '@/lib/health-history'
import { planConstraintDefaults } from '@/lib/plan-constraints'
import { runningBackgroundSchema } from '@/lib/goal-feasibility'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { estimateWorkout } from '@/lib/workout-estimate'
import {
  ownedIdWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { getPrismaClient } from '@/server/db/client'
import {
  assertGoalFeasible,
  feasibilityGoalFromRecord,
  readGoalFeasibilityContext,
} from '@/server/goals/feasibility'
import { initialAssessmentPrescription } from './policy'
import { activityDayBoundary } from '@/server/activity/history'
import { activityReadScope } from '@/server/activity/visibility'
import {
  hasConflictingPrePlanMetrics,
  isCurrentPrePlanObservation,
  prePlanObservation,
  readPrePlanObservation,
} from './preplan-observation'
import {
  assertSkippedAssessmentPublicationSettled,
  hasNoAssessmentPublicationEffect,
} from './skipped-publication'
import { activityDuplicateGroup } from '@/server/activity/duplicate-group'
import { planTransaction } from '../transaction'
import { constraintsFromDraft } from '../content'
import { readAssessmentSetup, readMissedAssessmentSessions } from './preplan-history'
import { assessmentDraftLimitConflict } from './draft-limits'
import { publicationPayloadSchema } from '@/server/intervals/publication-contract'
import { hasSettledSupersededIntent } from '@/server/intervals/publication-baseline'

const commandSchema = z.strictObject({
  goalId: z.uuid(),
  draftId: z.uuid().optional(),
  createNewPlan: z.boolean().optional(),
  restartSkipped: z.boolean().optional(),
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

async function saveAssessmentDate(
  tx: Prisma.TransactionClient,
  assessment: NonNullable<
    Awaited<ReturnType<Prisma.TransactionClient['goalAssessment']['findFirst']>>
  >,
  date: string,
  today: string,
  now: Date,
) {
  const previousDate = assessment.scheduledDate.toISOString().slice(0, 10)
  if (previousDate === date) return assessment
  if (previousDate >= today)
    return tx.goalAssessment.update({
      where: { userId_id: { userId: assessment.userId, id: assessment.id } },
      data: { scheduledDate: new Date(`${date}T00:00:00.000Z`), status: 'PENDING' },
    })

  const publication = await tx.workoutPublication.findUnique({
    where: {
      userId_provider_localWorkoutId: {
        userId: assessment.userId,
        provider: 'INTERVALS',
        localWorkoutId: assessment.id,
      },
    },
  })
  const confirmed = publicationPayloadSchema.safeParse(publication?.lastConfirmedPayload)
  const intent = publicationPayloadSchema.safeParse(publication?.payload)
  const settledSuperseded = publication ? hasSettledSupersededIntent(publication) : false
  if (
    publication &&
    (publication.pendingWrite ||
      publication.leaseToken ||
      (!['PUBLISHED', 'CANCELLED'].includes(publication.status) &&
        !settledSuperseded &&
        !hasNoAssessmentPublicationEffect(publication)))
  )
    throw new PrePlanAssessmentConflictError()
  // Keep the provider's stable ID while its confirmed event may still be upcoming.
  const baseline =
    publication && ['PUBLISHED', 'CANCELLED'].includes(publication.status) ? intent : confirmed
  // A lookup on the original date cannot rule out a manually moved remote event.
  let keepPublicationIdentity =
    !!publication &&
    settledSuperseded &&
    (publication.errorCode === 'STALE_BASELINE_VERIFIED' ||
      (confirmed.success && confirmed.data.cancelled && intent.success && !intent.data.cancelled))
  if (
    publication &&
    publication.status !== 'CANCELLED' &&
    !hasNoAssessmentPublicationEffect(publication)
  ) {
    if (!baseline.success) keepPublicationIdentity = true
    else if (!baseline.data.cancelled) {
      try {
        keepPublicationIdentity =
          keepPublicationIdentity ||
          baseline.data.schedule.localDate >=
            healthLocalDay(now.toISOString(), baseline.data.schedule.timeZone)
      } catch {
        keepPublicationIdentity = true
      }
    }
  }
  const missedSessions = [
    ...readMissedAssessmentSessions(assessment.result),
    {
      id: keepPublicationIdentity ? randomUUID() : assessment.id,
      date: previousDate,
      timezone: assessment.timezone,
      definition: workoutDefinitionSchema.parse(assessment.definition),
    },
  ]
  const assessmentSetup = readAssessmentSetup(assessment.result)
  return tx.goalAssessment.update({
    where: { userId_id: { userId: assessment.userId, id: assessment.id } },
    data: {
      ...(keepPublicationIdentity ? {} : { id: randomUUID() }),
      scheduledDate: new Date(`${date}T00:00:00.000Z`),
      status: 'PENDING',
      result: { missedSessions, ...(assessmentSetup ? { assessmentSetup } : {}) },
    },
  })
}

/** Creates exactly one stable publishable assessment for an owned Goal. */
export async function startPrePlanAssessment(owner: OwnerContext, raw: unknown, now = new Date()) {
  const userId = ownerId(owner)
  const input = commandSchema.parse(raw)
  return planTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${userId}::uuid AND id = ${input.goalId}::uuid FOR UPDATE`
    const goal = await tx.goal.findFirst({
      where: ownedIdWhere(owner, input.goalId),
    })
    if (!goal || goal.archived) throw new OwnedResourceNotFoundError()
    const draft = input.draftId
      ? await tx.planDraft.findFirst({
          where: { userId, id: input.draftId, goalId: goal.id, state: { not: 'APPROVED' } },
        })
      : null
    if (input.draftId && (!draft || draft.planId || draft.baseRevisionId))
      throw new OwnedResourceNotFoundError()
    const existing = await tx.goalAssessment.findFirst({
      where: { userId, goalId: goal.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    if (existing?.status === 'SKIPPED' && !input.restartSkipped) return existing
    const previousObservation =
      existing && ['READY_TO_PLAN', 'PLAN_CREATED'].includes(existing.status)
        ? await readPrePlanObservation(tx, owner, existing.activityId)
        : null
    const needsNewAssessment =
      !!existing &&
      ['READY_TO_PLAN', 'PLAN_CREATED'].includes(existing.status) &&
      !isCurrentPrePlanObservation(previousObservation, existing.timezone, now) &&
      (existing.status === 'READY_TO_PLAN' ? !!previousObservation : true)
    if (existing && !needsNewAssessment && !['CANCELED', 'SKIPPED'].includes(existing.status)) {
      if (!draft || !['PENDING', 'NO_DATA'].includes(existing.status)) return existing
      await lockAssessment(tx, userId, existing.id)
      const current = await tx.goalAssessment.findFirst({ where: { userId, id: existing.id } })
      if (!current || !['PENDING', 'NO_DATA'].includes(current.status))
        throw new PrePlanAssessmentConflictError()
      const setup = readAssessmentSetup(current.result)
      const constraints = constraintsFromDraft(draft)
      const currentDefinition = workoutDefinitionSchema.parse(current.definition)
      const durationMinutes = Math.ceil(estimateWorkout(currentDefinition).durationSeconds.max / 60)
      const cap = Math.min(
        durationMinutes,
        setup?.maxSessionMinutes ?? durationMinutes,
        constraints.maxSessionMinutes ?? 20,
      )
      if (setup?.draftId === draft.id && durationMinutes <= cap) return current
      const receipt = await tx.workoutPublication.findUnique({
        where: {
          userId_provider_localWorkoutId: {
            userId,
            provider: 'INTERVALS',
            localWorkoutId: current.id,
          },
        },
      })
      if (receipt?.pendingWrite || receipt?.leaseToken || receipt?.status === 'UNCERTAIN')
        throw new PrePlanAssessmentConflictError()
      const date = current.scheduledDate.toISOString().slice(0, 10)
      if (durationMinutes > cap && date < healthLocalDay(now.toISOString(), current.timezone))
        throw new PrePlanAssessmentConflictError()
      const definition =
        durationMinutes > cap
          ? initialAssessmentPrescription(
              current.id,
              date,
              {
                ...constraints,
                // Keep the chosen date; changing the session does not reschedule it.
                availableWeekdays: [0, 1, 2, 3, 4, 5, 6],
                maxSessionMinutes: cap,
              },
              {
                // Keep an existing run-walk session conservative if profile data changed.
                runningBackground: currentDefinition.steps.some((step) => step.type === 'repeat')
                  ? 'new_runner'
                  : 'unknown',
                continuousRunning: z
                  .enum(['yes', 'no', 'unsure'])
                  .safeParse(current.continuousRunning).data,
              },
            ).definition
          : currentDefinition
      return tx.goalAssessment.update({
        where: { userId_id: { userId, id: current.id } },
        data: {
          definition,
          result: {
            ...(current.result &&
            typeof current.result === 'object' &&
            !Array.isArray(current.result)
              ? current.result
              : {}),
            missedSessions: readMissedAssessmentSessions(current.result),
            assessmentSetup: { draftId: draft.id, maxSessionMinutes: cap },
          },
        },
      })
    }
    const reusable =
      needsNewAssessment || (existing?.status === 'SKIPPED' && existing.activityId)
        ? null
        : existing
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    const defaults = draft
      ? constraintsFromDraft(draft)
      : planConstraintDefaults(profile, input.browserTimezone)
    const constraints = {
      ...defaults,
      maxSessionMinutes: Math.min(input.maxSessionMinutes, defaults.maxSessionMinutes ?? 20),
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
    const activePlan = await tx.trainingPlan.findFirst({
      where: { userId, goalId: goal.id, status: 'ACTIVE', currentRevisionId: { not: null } },
      select: { id: true },
    })
    if (activePlan && !input.createNewPlan)
      throw new PrePlanAssessmentUnavailableError(
        'This goal already has an active plan. Update the existing plan instead.',
      )
    if (needsNewAssessment && existing?.status === 'READY_TO_PLAN') {
      const receipt = await tx.workoutPublication.findUnique({
        where: {
          userId_provider_localWorkoutId: {
            userId,
            provider: 'INTERVALS',
            localWorkoutId: existing.id,
          },
        },
      })
      if (receipt?.pendingWrite || receipt?.leaseToken || receipt?.status === 'UNCERTAIN')
        throw new PrePlanAssessmentConflictError()
      await tx.goalAssessment.update({
        where: { userId_id: { userId, id: existing.id } },
        data: { status: 'CANCELED' },
      })
    }
    if (existing?.status === 'SKIPPED')
      await assertSkippedAssessmentPublicationSettled(tx, owner, goal.id)
    const scheduledDate = healthLocalDay(now.toISOString(), constraints.timezone)
    const prescription = initialAssessmentPrescription(
      reusable?.id ?? randomUUID(),
      scheduledDate,
      constraints,
      { runningBackground, continuousRunning: input.continuousRunning },
    )
    const missedSessions = reusable ? readMissedAssessmentSessions(reusable.result) : []
    const data = {
      policyVersion: 'initial-assessment-v2' as const,
      status: 'PENDING' as const,
      scheduledDate: new Date(`${prescription.scheduledDate}T00:00:00.000Z`),
      timezone: constraints.timezone,
      definition: prescription.definition,
      continuousRunning: input.continuousRunning ?? null,
      activityId: null,
      result: {
        missedSessions,
        assessmentSetup: {
          ...(draft ? { draftId: draft.id } : {}),
          maxSessionMinutes: Math.min(defaults.maxSessionMinutes ?? 20, 20),
        },
      },
      effort: null,
      discomfort: null,
      stoppedEarly: null,
    }
    return reusable
      ? tx.goalAssessment.update({ where: { id: reusable.id, userId }, data })
      : tx.goalAssessment.create({ data: { ...data, userId, goalId: goal.id } })
  })
}

export async function getPrePlanAssessment(owner: OwnerContext, goalId: string) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(goalId)
  const prisma = await getPrismaClient()
  const assessment = await prisma.goalAssessment.findFirst({
    where: { userId, goalId: id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: { plan: { select: { id: true } } },
  })
  if (!assessment) return null
  const result = await readPrePlanObservation(prisma, owner, assessment.activityId)
  const draftLimitConflict = await assessmentDraftLimitConflict(prisma, assessment)
  return {
    ...assessment,
    setup: readAssessmentSetup(assessment.result),
    draftLimitConflict,
    result,
  }
}

/** Owner-scoped status for every selectable goal, without exposing activity details. */
export async function listPrePlanAssessmentStates(owner: OwnerContext) {
  const userId = ownerId(owner)
  const prisma = await getPrismaClient()
  const assessments = await prisma.goalAssessment.findMany({
    where: {
      userId,
      goal: { archived: false },
    },
    select: { goalId: true, status: true, activityId: true, timezone: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  const seen = new Set<string>()
  const latest = assessments.filter((assessment) => {
    if (seen.has(assessment.goalId)) return false
    seen.add(assessment.goalId)
    return true
  })
  return Promise.all(
    latest.map(async (assessment) => {
      const observation = ['READY_TO_PLAN', 'PLAN_CREATED'].includes(assessment.status)
        ? await readPrePlanObservation(prisma, owner, assessment.activityId)
        : null
      const recorded =
        ['READY_TO_PLAN', 'PLAN_CREATED'].includes(assessment.status) &&
        isCurrentPrePlanObservation(observation, assessment.timezone)
      return {
        goalId: assessment.goalId,
        recorded,
        ...(assessment.status === 'SKIPPED' ? { skipped: true } : {}),
        pending:
          !recorded &&
          (['PENDING', 'NO_DATA', 'RECORDED'].includes(assessment.status) ||
            (assessment.status === 'READY_TO_PLAN' && !observation)),
      }
    }),
  )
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
    const now = new Date()
    if (!assessment || date < healthLocalDay(now.toISOString(), assessment.timezone))
      throw new PrePlanAssessmentConflictError()
    return saveAssessmentDate(
      tx,
      assessment,
      date,
      healthLocalDay(now.toISOString(), assessment.timezone),
      now,
    )
  })
}

/** Update the suggested session only while the assessment is still awaiting a result. */
export async function updatePrePlanAssessmentSettings(owner: OwnerContext, raw: unknown) {
  const userId = ownerId(owner)
  const input = z
    .strictObject({
      assessmentId: z.uuid(),
      goalId: z.uuid(),
      draftId: z.uuid().optional(),
      expectedUpdatedAt: z.iso.datetime({ offset: true }),
      continuousRunning: z.enum(['yes', 'no', 'unsure']),
      maxSessionMinutes: z.coerce.number().int().min(5).max(20),
    })
    .parse(raw)
  return planTransaction(async (tx) => {
    await lockAssessment(tx, userId, input.assessmentId)
    const assessment = await tx.goalAssessment.findFirst({
      where: {
        userId,
        id: input.assessmentId,
        goalId: input.goalId,
        status: { in: ['PENDING', 'NO_DATA'] },
        goal: { archived: false },
      },
    })
    if (!assessment || assessment.updatedAt.toISOString() !== input.expectedUpdatedAt)
      throw new PrePlanAssessmentConflictError()
    if (
      assessment.scheduledDate.toISOString().slice(0, 10) <
      healthLocalDay(new Date().toISOString(), assessment.timezone)
    )
      throw new PrePlanAssessmentConflictError()
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    const setup = readAssessmentSetup(assessment.result)
    if (setup?.draftId && input.draftId && setup.draftId !== input.draftId)
      throw new PrePlanAssessmentConflictError()
    const draftId = setup?.draftId ?? input.draftId
    const draft = draftId
      ? await tx.planDraft.findFirst({
          where: {
            userId,
            id: draftId,
            goalId: input.goalId,
            planId: null,
            state: { not: 'APPROVED' },
          },
        })
      : null
    if (draftId && !draft && (input.draftId || !setup)) throw new OwnedResourceNotFoundError()
    const base = draft
      ? constraintsFromDraft(draft)
      : planConstraintDefaults(profile, assessment.timezone)
    const constraints = {
      ...base,
      // Legacy assessments lack their original schedule. Preserve their existing
      // duration rather than silently widening an unknown limit.
      maxSessionMinutes: Math.min(
        input.maxSessionMinutes,
        base.maxSessionMinutes ?? 20,
        setup?.maxSessionMinutes ??
          Math.ceil(
            estimateWorkout(workoutDefinitionSchema.parse(assessment.definition)).durationSeconds
              .max / 60,
          ),
      ),
    }
    const context = await readGoalFeasibilityContext(owner, tx, {
      goalId: assessment.goalId,
      timezone: assessment.timezone,
    })
    const prescription = initialAssessmentPrescription(
      assessment.id,
      assessment.scheduledDate.toISOString().slice(0, 10),
      constraints,
      {
        runningBackground: runningBackgroundSchema.parse(context.background),
        continuousRunning: input.continuousRunning,
      },
    )
    return tx.goalAssessment.update({
      where: { userId_id: { userId, id: assessment.id } },
      data: { definition: prescription.definition, continuousRunning: input.continuousRunning },
    })
  })
}

/** Save the date chosen for publication without overwriting a concurrent reschedule. */
export async function preparePrePlanAssessmentPublication(
  owner: OwnerContext,
  input: { goalId: string; assessmentId: string; selectedDate: string; expectedDate: string },
  now = new Date(),
) {
  const userId = ownerId(owner)
  const goalId = assessmentIdSchema.parse(input.goalId)
  const assessmentId = assessmentIdSchema.parse(input.assessmentId)
  const selectedDate = z.iso.date().parse(input.selectedDate)
  const expectedDate = z.iso.date().parse(input.expectedDate)
  const prisma = await getPrismaClient()
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${userId}::uuid AND id = ${goalId}::uuid FOR UPDATE`
    await lockAssessment(tx, userId, assessmentId)
    let assessment = await tx.goalAssessment.findFirst({
      where: {
        userId,
        id: assessmentId,
        goalId,
        status: { in: ['PENDING', 'NO_DATA'] },
        goal: { archived: false },
      },
    })
    if (!assessment) {
      const current = await tx.goalAssessment.findFirst({
        where: {
          userId,
          goalId,
          status: { in: ['PENDING', 'NO_DATA'] },
          goal: { archived: false },
        },
      })
      if (
        current &&
        current.scheduledDate.toISOString().slice(0, 10) === selectedDate &&
        readMissedAssessmentSessions(current.result).some(
          (item) => item.id === assessmentId && item.date === expectedDate,
        )
      ) {
        await lockAssessment(tx, userId, current.id)
        assessment = await tx.goalAssessment.findFirst({
          where: { userId, id: current.id, goalId },
        })
        if (assessment && assessment.scheduledDate.toISOString().slice(0, 10) === selectedDate)
          return {
            assessmentId: assessment.id,
            scheduledDate: selectedDate,
            today: healthLocalDay(now.toISOString(), assessment.timezone),
          }
      }
      throw new PrePlanAssessmentConflictError()
    }
    const currentDate = assessment.scheduledDate.toISOString().slice(0, 10)
    const today = healthLocalDay(now.toISOString(), assessment.timezone)
    const nextDate = selectedDate
    if (nextDate < today) throw new PrePlanAssessmentConflictError()
    if (currentDate !== expectedDate && currentDate !== nextDate)
      throw new PrePlanAssessmentConflictError()
    const saved = await saveAssessmentDate(tx, assessment, nextDate, today, now)
    return { assessmentId: saved.id, scheduledDate: nextDate, today }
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
    const existing = await tx.goalAssessment.findFirst({
      where: { userId, goalId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    if (existing) {
      await lockAssessment(tx, userId, existing.id)
      const current = await tx.goalAssessment.findFirst({ where: { userId, id: existing.id } })
      if (
        !current ||
        !['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN', 'SKIPPED'].includes(current.status)
      )
        throw new PrePlanAssessmentConflictError()
      if (
        current.status === 'READY_TO_PLAN' &&
        (await readPrePlanObservation(tx, owner, current.activityId))
      )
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
      where: {
        userId,
        id,
        status: { in: ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'] },
        goal: { archived: false },
      },
    })
    if (!assessment) throw new PrePlanAssessmentConflictError()
    if (
      assessment.status === 'READY_TO_PLAN' &&
      (await readPrePlanObservation(tx, owner, assessment.activityId))
    )
      throw new PrePlanAssessmentConflictError()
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
            OR: [
              { goalAssessment: null },
              { goalAssessment: { is: { userId, id: assessment.id } } },
            ],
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
          where: { userId, id: { not: assessment.id }, activityId: { in: duplicateIds } },
          select: { id: true },
        })))
    )
      throw new PrePlanAssessmentConflictError()
    workoutDefinitionSchema.parse(assessment.definition)
    const result = prePlanObservation(activity)
    if (
      hasConflictingPrePlanMetrics(activity) ||
      ((result.durationSeconds === null || result.durationSeconds <= 0) &&
        (result.distanceMeters === null || result.distanceMeters <= 0))
    ) {
      if (assessment.status === 'READY_TO_PLAN') return assessment
      return tx.goalAssessment.update({
        where: { userId_id: { userId, id } },
        data: { status: 'NO_DATA' },
      })
    }
    // Keep feedback already saved for the same activity when it is reclassified
    // as an assessment. A deliberately cleared record remains empty.
    const savedFeedback =
      assessment.activityId === activity.id
        ? assessment
        : await tx.workoutFeedback.findFirst({
            where: { userId, activityId: activity.id },
            orderBy: [{ updatedAt: 'desc' }, { workoutId: 'asc' }],
            select: { effort: true, discomfort: true, stoppedEarly: true },
          })
    const assessmentSetup = readAssessmentSetup(assessment.result)
    return tx.goalAssessment.update({
      where: { userId_id: { userId, id } },
      data: {
        activityId: activity.id,
        result: {
          ...result,
          missedSessions: readMissedAssessmentSessions(assessment.result),
          ...(assessmentSetup ? { assessmentSetup } : {}),
        },
        status: 'READY_TO_PLAN',
        effort: feedback.effort ?? savedFeedback?.effort ?? null,
        discomfort: feedback.discomfort ?? savedFeedback?.discomfort ?? null,
        stoppedEarly: feedback.stoppedEarly ?? savedFeedback?.stoppedEarly ?? null,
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
          OR: [{ goalAssessment: null }, { goalAssessment: { is: { userId, id: assessment.id } } }],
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
