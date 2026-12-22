import 'server-only'
import { assertNoPendingAssessmentDeletion } from './deletion-state'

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
  assessRunningFitness,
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
  AssessmentPendingError,
  assertSkippedAssessmentPublicationSettled,
  hasNoAssessmentPublicationEffect,
} from './skipped-publication'
import { activityDuplicateGroup } from '@/server/activity/duplicate-group'
import { assertNoActivePlan, planTransaction } from '../transaction'
import { constraintsFromDraft } from '../content'
import { readAssessmentSetup, readMissedAssessmentSessions } from './preplan-history'
import { assessmentDraftLimitConflict } from './draft-limits'
import { publicationPayloadSchema } from '@/server/intervals/publication-contract'
import { hasSettledSupersededIntent } from '@/server/intervals/publication-baseline'

const assessmentCommandFields = {
  draftId: z.uuid().optional(),
  createNewPlan: z.boolean().optional(),
  restartSkipped: z.boolean().optional(),
  browserTimezone: z.string().optional(),
  continuousRunning: z.enum(['yes', 'no', 'unsure']).optional(),
  maxSessionMinutes: z.coerce.number().int().min(5).max(20).default(20),
}
const commandSchema = z.union([
  z.strictObject({ ...assessmentCommandFields, goalId: z.uuid() }),
  z.strictObject({ ...assessmentCommandFields, purpose: z.literal('RUNNING_FITNESS') }),
])
const assessmentIdSchema = z.uuid()
async function lockAssessment(tx: Prisma.TransactionClient, userId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM goal_assessments WHERE user_id = ${userId}::uuid AND id = ${id}::uuid FOR UPDATE`
}

export class PrePlanAssessmentUnavailableError extends Error {}
export class PrePlanAssessmentDurationError extends PrePlanAssessmentUnavailableError {
  constructor() {
    super('Set the maximum session duration to at least 20 minutes to continue.')
  }
}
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
      (publication.status !== 'SUCCESS' &&
        !settledSuperseded &&
        !hasNoAssessmentPublicationEffect(publication)))
  )
    throw new PrePlanAssessmentConflictError()
  // Keep the provider's stable ID while its confirmed event may still be upcoming.
  const baseline = publication && publication.status === 'SUCCESS' ? intent : confirmed
  // A lookup on the original date cannot rule out a manually moved remote event.
  let keepPublicationIdentity =
    !!publication &&
    settledSuperseded &&
    (publication.errorCode === 'OBSOLETE_BASELINE_VERIFIED' ||
      (confirmed.success && confirmed.data.cancelled && intent.success && !intent.data.cancelled))
  if (
    publication &&
    !(publication.status === 'SUCCESS' && publication.operation === 'CANCEL') &&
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

/** Create or resume the assessment belonging to the current plan setup. */
export async function startPrePlanAssessment(owner: OwnerContext, raw: unknown, now = new Date()) {
  const userId = ownerId(owner)
  const input = commandSchema.parse(raw)
  return planTransaction(async (tx) => {
    const goalId = 'goalId' in input ? input.goalId : null
    if (goalId)
      await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${userId}::uuid AND id = ${goalId}::uuid FOR UPDATE`
    const goal = goalId ? await tx.goal.findFirst({ where: ownedIdWhere(owner, goalId) }) : null
    if (goalId && (!goal || goal.archived)) throw new OwnedResourceNotFoundError()
    await assertNoActivePlan(tx, owner)
    await assertNoPendingAssessmentDeletion(tx, owner)
    const draft = input.draftId
      ? await tx.planDraft.findFirst({
          where: { userId, id: input.draftId, goalId, state: { not: 'APPROVED' } },
        })
      : null
    if (input.draftId && (!draft || draft.planId || draft.baseRevisionId))
      throw new OwnedResourceNotFoundError()
    const existing = await tx.goalAssessment.findFirst({
      where: {
        userId,
        setup: {
          goalId,
          OR: [{ draftId: null }, { draft: { state: { not: 'APPROVED' } } }],
        },
      },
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
      (existing.status === 'PLAN_CREATED' ||
        (!isCurrentPrePlanObservation(previousObservation, existing.timezone, now) &&
          !!previousObservation))
    if (existing && !needsNewAssessment && !['CANCELED', 'SKIPPED'].includes(existing.status)) {
      if (!draft || !['PENDING', 'NO_DATA'].includes(existing.status)) return existing
      await lockAssessment(tx, userId, existing.id)
      const current = await tx.goalAssessment.findFirst({
        where: { userId, id: existing.id },
        include: { setup: { select: { draftId: true } } },
      })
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
      if (durationMinutes > cap) throw new PrePlanAssessmentDurationError()
      const boundDraftId = current.setup.draftId ?? setup?.draftId
      if (boundDraftId && boundDraftId !== draft.id) throw new PrePlanAssessmentConflictError()
      if (boundDraftId === draft.id && durationMinutes <= cap) return current
      const receipt = await tx.workoutPublication.findUnique({
        where: {
          userId_provider_localWorkoutId: {
            userId,
            provider: 'INTERVALS',
            localWorkoutId: current.id,
          },
        },
      })
      if (receipt?.pendingWrite || receipt?.leaseToken) throw new PrePlanAssessmentConflictError()
      await tx.planSetup.update({
        where: { userId_id: { userId, id: current.setupId } },
        data: { draftId: draft.id },
      })
      return tx.goalAssessment.update({
        where: { userId_id: { userId, id: current.id } },
        data: {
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
    if (defaults.maxSessionMinutes !== null && defaults.maxSessionMinutes < 20)
      throw new PrePlanAssessmentDurationError()
    const constraints = { ...defaults, maxSessionMinutes: 20 }
    const feasibility = goal
      ? await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
          now,
          constraints,
          timezone: constraints.timezone,
          goalId: goal.id,
        })
      : await assessRunningFitness(owner, tx, { now, constraints, timezone: constraints.timezone })
    if (feasibility.assessment.assessmentRecommendation !== 'optional_easy_session')
      throw new PrePlanAssessmentUnavailableError(
        'Current evidence does not recommend an assessment.',
      )
    const runningBackground = runningBackgroundSchema.parse(feasibility.context.background)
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
      if (receipt?.pendingWrite || receipt?.leaseToken) throw new PrePlanAssessmentConflictError()
      await tx.goalAssessment.update({
        where: { userId_id: { userId, id: existing.id } },
        data: { status: 'CANCELED' },
      })
    }
    if (existing?.status === 'SKIPPED')
      await assertSkippedAssessmentPublicationSettled(tx, owner, goalId)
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
    if (reusable) {
      if (draft)
        await tx.planSetup.update({
          where: { userId_id: { userId, id: reusable.setupId } },
          data: { draftId: draft.id },
        })
      return tx.goalAssessment.update({ where: { id: reusable.id, userId }, data })
    }
    const setup = await tx.planSetup.create({
      data: {
        userId,
        goalId,
        purpose: goalId ? 'GOAL' : 'RUNNING_FITNESS',
        ...(draft ? { draftId: draft.id } : {}),
      },
    })
    return tx.goalAssessment.create({ data: { ...data, userId, setupId: setup.id } })
  })
}

export async function getPrePlanAssessment(owner: OwnerContext, goalId: string) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(goalId)
  const prisma = await getPrismaClient()
  const assessment = await prisma.goalAssessment.findFirst({
    where: { userId, setup: { goalId: id } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: { plan: { select: { id: true } }, setup: { select: { goalId: true, draftId: true } } },
  })
  if (!assessment) return null
  return describePrePlanAssessment(prisma, owner, assessment)
}

async function describePrePlanAssessment(
  prisma: Awaited<ReturnType<typeof getPrismaClient>>,
  owner: OwnerContext,
  assessment: Prisma.GoalAssessmentGetPayload<{
    include: { plan: { select: { id: true } }; setup: { select: { goalId: true; draftId: true } } }
  }>,
) {
  const result = await readPrePlanObservation(prisma, owner, assessment.activityId)
  const draftLimitConflict = await assessmentDraftLimitConflict(prisma, assessment)
  const savedSetup = readAssessmentSetup(assessment.result)
  return {
    ...assessment,
    goalId: assessment.setup.goalId,
    setup: savedSetup
      ? {
          ...savedSetup,
          ...(assessment.setup.draftId ? { draftId: assessment.setup.draftId } : {}),
        }
      : assessment.setup.draftId
        ? { draftId: assessment.setup.draftId, maxSessionMinutes: 20 }
        : null,
    draftLimitConflict,
    result,
  }
}

/** Read the exact assessment by its identity, scoped to its owner. */
export async function getPrePlanAssessmentById(owner: OwnerContext, rawId: string) {
  const userId = ownerId(owner)
  const id = assessmentIdSchema.parse(rawId)
  const prisma = await getPrismaClient()
  const assessment = await prisma.goalAssessment.findFirst({
    where: { id, userId },
    include: { plan: { select: { id: true } }, setup: { select: { goalId: true, draftId: true } } },
  })
  if (!assessment) throw new OwnedResourceNotFoundError()
  return describePrePlanAssessment(prisma, owner, assessment)
}

/** Owner-scoped status for every selectable goal, without exposing activity details. */
export async function listPrePlanAssessmentStates(owner: OwnerContext) {
  const userId = ownerId(owner)
  const prisma = await getPrismaClient()
  const assessments = await prisma.goalAssessment.findMany({
    where: {
      userId,
      status: { in: ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN', 'SKIPPED'] },
      setup: {
        AND: [
          { OR: [{ goalId: null }, { goal: { archived: false } }] },
          { OR: [{ draftId: null }, { draft: { state: { not: 'APPROVED' } } }] },
        ],
      },
    },
    select: {
      id: true,
      setup: { select: { goalId: true } },
      status: true,
      activityId: true,
      timezone: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  const seen = new Set<string>()
  const latest = assessments.filter((assessment) => {
    const key = assessment.setup.goalId ?? 'RUNNING_FITNESS'
    if (seen.has(key)) return false
    seen.add(key)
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
        assessmentId: assessment.id,
        goalId: assessment.setup.goalId,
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
        setup: { OR: [{ goalId: null }, { goal: { archived: false } }] },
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
        setup: { goalId: input.goalId, goal: { archived: false } },
        status: { in: ['PENDING', 'NO_DATA'] },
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
      goalId: input.goalId,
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
  input: {
    goalId: string | null
    assessmentId: string
    selectedDate: string
    expectedDate: string
  },
  now = new Date(),
) {
  const userId = ownerId(owner)
  const goalId = input.goalId === null ? null : assessmentIdSchema.parse(input.goalId)
  const assessmentId = assessmentIdSchema.parse(input.assessmentId)
  const selectedDate = z.iso.date().parse(input.selectedDate)
  const expectedDate = z.iso.date().parse(input.expectedDate)
  const prisma = await getPrismaClient()
  return prisma.$transaction(async (tx) => {
    if (goalId)
      await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${userId}::uuid AND id = ${goalId}::uuid FOR UPDATE`
    await lockAssessment(tx, userId, assessmentId)
    let assessment = await tx.goalAssessment.findFirst({
      where: {
        userId,
        id: assessmentId,
        setup: { goalId, ...(goalId ? { goal: { archived: false } } : {}) },
        status: { in: ['PENDING', 'NO_DATA'] },
      },
    })
    if (!assessment) {
      const current = await tx.goalAssessment.findFirst({
        where: {
          userId,
          setup: { goalId, ...(goalId ? { goal: { archived: false } } : {}) },
          status: { in: ['PENDING', 'NO_DATA'] },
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
          where: { userId, id: current.id, setup: { goalId } },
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
    await assertNoActivePlan(tx, owner)
    const existing = await tx.goalAssessment.findFirst({
      where: {
        userId,
        status: { in: ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN', 'SKIPPED'] },
        setup: { goalId: id, OR: [{ draftId: null }, { draft: { state: { not: 'APPROVED' } } }] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    if (existing) {
      await lockAssessment(tx, userId, existing.id)
      const current = await tx.goalAssessment.findFirst({ where: { userId, id: existing.id } })
      if (!current) throw new PrePlanAssessmentConflictError()
      if (current.status !== 'SKIPPED') throw new AssessmentPendingError()
      return current
    }
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    const constraints = planConstraintDefaults(profile, browserTimezone)
    const date = healthLocalDay(now.toISOString(), constraints.timezone)
    const prescription = initialAssessmentPrescription(randomUUID(), date, constraints, {
      runningBackground: runningBackgroundSchema.parse(profile?.runningBackground ?? 'unknown'),
      continuousRunning: 'unsure',
    })
    const setup = await tx.planSetup.create({ data: { userId, goalId: goal.id } })
    return tx.goalAssessment.create({
      data: {
        id: prescription.workoutId,
        userId,
        setupId: setup.id,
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
        setup: { OR: [{ goalId: null }, { goal: { archived: false } }] },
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
