import 'server-only'
import { reconcileOwnerPlanCompletionsInTransaction } from './automatic-completion'
import { readMissedAssessmentSessions } from './assessment/preplan-history'

import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { planSnapshotSchema as scheduleSnapshotSchema } from '@/lib/plan-snapshot'
import {
  addCalendarDays,
  calendarQuerySchema,
  calendarRange,
  calendarToday,
  rescheduleWorkoutSchema,
  type CalendarWorkout,
  type TrainingCalendarData,
} from '@/lib/training-calendar'
import { resolveAthleteTimezone, timezoneSchema } from '@/lib/plan-constraints'
import {
  ownerId,
  ownedIdWhere,
  ownedWhere,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { activityReadScope } from '@/server/activity/visibility'
import { planContentSchema, scheduledPlanWorkoutSchema, type HistoricalWorkout } from './content'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { appendApprovedRevision } from './snapshots'
import { planTransaction, PlanConflictError, assertActivePlan } from './transaction'
import { workoutCompletionAt } from './completion'
import { calendarPublicationState } from './calendar-publication'
import { pausePeriod } from './pause-period'

export class CalendarEditError extends Error {}

export async function getTrainingCalendar(
  owner: OwnerContext,
  input: unknown = {},
  now = new Date(),
  browserTimezone?: string,
): Promise<TrainingCalendarData> {
  const userId = ownerId(owner)
  const query = calendarQuerySchema.parse(input)
  return planTransaction(async (tx) => {
    await reconcileOwnerPlanCompletionsInTransaction(tx, owner, now)
    const profile = await tx.athleteProfile.findUnique({
      where: { userId },
      select: { preferredTimezone: true },
    })
    const preferredTimezone = timezoneSchema.safeParse(profile?.preferredTimezone).data ?? null
    const timezone = resolveAthleteTimezone(preferredTimezone, browserTimezone)
    const today = calendarToday(timezone, now)
    const date = query.date ?? today
    const range = calendarRange(date, query.view)
    const plans = await tx.trainingPlan.findMany({
      where: ownedWhere(owner, { currentRevisionId: { not: null } }),
      include: {
        pauses: {
          orderBy: [{ startDate: 'asc' }, { startedAt: 'asc' }],
          where: {
            startedAt: { lt: new Date(`${addCalendarDays(range.end, 2)}T00:00:00Z`) },
            OR: [
              { endedAt: null },
              { endedAt: { gte: new Date(`${addCalendarDays(range.start, -1)}T00:00:00Z`) } },
            ],
          },
        },
        currentRevision: {
          include: {
            workouts: {
              where: {
                scheduledDate: {
                  gte: new Date(`${range.start}T00:00:00Z`),
                  lte: new Date(`${range.end}T00:00:00Z`),
                },
              },
              include: { workout: true },
              orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
            },
          },
        },
      },
      orderBy: { id: 'asc' },
    })
    const visibleActivityScope = await activityReadScope(owner, tx)
    const linkedIds = plans.flatMap(
      (p) =>
        p.currentRevision?.workouts
          .map((w) => w.workout.completedActivityId)
          .filter((id): id is string => !!id) ?? [],
    )
    const activities = await tx.activity.findMany({
      where: {
        AND: [
          visibleActivityScope,
          {
            OR: [
              {
                startedAt: {
                  gte: new Date(`${addCalendarDays(range.start, -2)}T00:00:00Z`),
                  lt: new Date(`${addCalendarDays(range.end, 3)}T00:00:00Z`),
                },
              },
              { id: { in: linkedIds } },
            ],
          },
        ],
      },
      select: {
        id: true,
        activityTitle: true,
        sportType: true,
        sourceTimezone: true,
        startedAt: true,
        plannedWorkout: { select: { id: true } },
        goalAssessment: { select: { id: true } },
      },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
    })
    const visibleActivities = new Map(activities.map((a) => [a.id, a]))
    const history = await tx.planRevisionWorkout.findMany({
      where: ownedWhere(owner, {
        planId: { in: plans.map((p) => p.id) },
        workoutId: {
          in: plans.flatMap((p) => p.currentRevision?.workouts.map((w) => w.workoutId) ?? []),
        },
      }),
      select: { workoutId: true, scheduledDate: true, timezone: true },
      orderBy: { revision: { revisionNumber: 'desc' } },
    })
    const workouts: CalendarWorkout[] = []
    const publications = await tx.workoutPublication.findMany({
      where: ownedWhere(owner, {
        provider: 'INTERVALS' as const,
        localWorkoutId: {
          in: plans.flatMap(
            (plan) => plan.currentRevision?.workouts.map((row) => row.workoutId) ?? [],
          ),
        },
      }),
    })
    const publicationByWorkout = new Map(publications.map((row) => [row.localWorkoutId, row]))
    const assessments = await tx.goalAssessment.findMany({
      where: ownedWhere(owner, {
        status: {
          in: [
            'PENDING',
            'NO_DATA',
            'RECORDED',
            'READY_TO_PLAN',
            'PLAN_CREATED',
            'SKIPPED',
            'CANCELED',
          ],
        },
      }),
      include: {
        setup: { include: { goal: { select: { id: true, archived: true } } } },
        activity: { select: { id: true, activityTitle: true, sportType: true, startedAt: true } },
      },
      orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }],
    })
    // A completed assessment may have been recorded outside the visible range.
    // Resolve its actual day before deciding whether its scheduled day belongs here.
    const missingAssessmentActivities = assessments
      .map((assessment) => assessment.activityId)
      .filter((id): id is string => !!id && !visibleActivities.has(id))
    if (missingAssessmentActivities.length) {
      const linkedActivities = await tx.activity.findMany({
        where: { AND: [visibleActivityScope, { id: { in: missingAssessmentActivities } }] },
        select: {
          id: true,
          activityTitle: true,
          sportType: true,
          sourceTimezone: true,
          startedAt: true,
          plannedWorkout: { select: { id: true } },
          goalAssessment: { select: { id: true } },
        },
      })
      for (const activity of linkedActivities) visibleActivities.set(activity.id, activity)
    }
    const assessmentPublications = await tx.workoutPublication.findMany({
      where: ownedWhere(owner, {
        provider: 'INTERVALS' as const,
        localWorkoutId: { in: assessments.map((assessment) => assessment.id) },
      }),
    })
    const assessmentPublicationByWorkout = new Map(
      assessmentPublications.map((receipt) => [receipt.localWorkoutId, receipt]),
    )
    for (const assessment of assessments) {
      for (const missed of readMissedAssessmentSessions(assessment.result)) {
        if (missed.date < range.start || missed.date > range.end) continue
        workouts.push({
          id: missed.id,
          planId: null,
          revisionId: null,
          goalId: assessment.setup.goal?.id,
          goalArchived: assessment.setup.goal?.archived,
          assessmentPlanningActive: false,
          source: 'GOAL_ASSESSMENT',
          name: missed.definition.name.replace(/^Optional easy\b/i, 'Easy'),
          purpose: 'INITIAL_ASSESSMENT',
          sport: missed.definition.sport,
          definition: missed.definition,
          date: missed.date,
          timezone: missed.timezone,
          status: 'missed',
          locked: false,
          providerCancellationRequired: false,
          providerRecoveryRequired: false,
          editable: false,
          movedFrom: null,
          minDate: missed.date,
          maxDate: missed.date,
          activity: null,
        })
      }
      const scheduledDate = assessment.scheduledDate.toISOString().slice(0, 10)
      // A failed or rescheduled assessment can retain an older linked activity.
      // Keep that activity in the calendar history, separate from the pending session.
      const activity =
        !['PENDING', 'NO_DATA'].includes(assessment.status) && assessment.activity
          ? visibleActivities.get(assessment.activity.id)
          : undefined
      if (
        (assessment.status === 'SKIPPED' && !activity) ||
        (assessment.status === 'CANCELED' && !assessment.activityId)
      )
        continue
      if (
        assessment.setup.goal?.archived &&
        assessment.status !== 'PLAN_CREATED' &&
        (!['READY_TO_PLAN', 'CANCELED', 'SKIPPED'].includes(assessment.status) || !activity)
      )
        continue
      const date = activity ? calendarToday(assessment.timezone, activity.startedAt) : scheduledDate
      if (date < range.start || date > range.end) continue
      const definition = workoutDefinitionSchema.parse(assessment.definition)
      const provider = calendarPublicationState(assessmentPublicationByWorkout.get(assessment.id))
      workouts.push({
        id: assessment.id,
        planId: null,
        revisionId: null,
        goalId: assessment.setup.goal?.id,
        goalArchived: assessment.setup.goal?.archived,
        assessmentPlanningActive:
          !assessment.setup.goal?.archived &&
          !['PLAN_CREATED', 'CANCELED', 'SKIPPED'].includes(assessment.status),
        source: 'GOAL_ASSESSMENT',
        name: definition.name.replace(/^Optional easy\b/i, 'Easy'),
        purpose: 'INITIAL_ASSESSMENT',
        sport: definition.sport,
        definition,
        date,
        timezone: assessment.timezone,
        status:
          activity || assessment.status === 'PLAN_CREATED'
            ? 'completed'
            : ['PENDING', 'NO_DATA'].includes(assessment.status) &&
                scheduledDate < calendarToday(assessment.timezone, now)
              ? 'missed'
              : 'planned',
        locked: false,
        providerCancellationRequired: provider.cancellationRequired,
        providerRecoveryRequired: provider.recoveryRequired,
        editable: false,
        movedFrom: null,
        minDate: scheduledDate,
        maxDate: scheduledDate,
        activity: activity
          ? {
              id: activity.id,
              title: activity.activityTitle ?? activity.sportType,
            }
          : null,
      })
    }
    const windows: { startDate: string; endDate: string }[] = []
    for (const plan of plans) {
      const revision = plan.currentRevision
      if (!revision) continue
      const snapshot = scheduleSnapshotSchema.parse(revision.snapshot)
      if (plan.status === 'ACTIVE') windows.push(snapshot.detailWindow)
      for (const member of revision.workouts) {
        const date = member.scheduledDate.toISOString().slice(0, 10)
        if (date < range.start || date > range.end) continue
        if (member.workout.removedByPause) continue
        const terminal = plan.status === 'CANCELED' || plan.status === 'COMPLETED'
        const endedDay = plan.endedAt ? calendarToday(member.timezone, plan.endedAt) : null
        if (terminal && !workoutCompletionAt(member.workout) && (!endedDay || date >= endedDay))
          continue
        const canonical = scheduledPlanWorkoutSchema.parse({
          workoutId: member.workoutId,
          scheduledDate: date,
          definition: member.definition,
          cancelled: member.cancelled,
        })
        const localToday = calendarToday(member.timezone, now)
        const completed = !!workoutCompletionAt(member.workout)
        const provider = calendarPublicationState(publicationByWorkout.get(member.workoutId))
        const previous = history.find(
          (w) =>
            w.workoutId === member.workoutId &&
            (w.scheduledDate.getTime() !== member.scheduledDate.getTime() ||
              w.timezone !== member.timezone),
        )
        const previousDate = previous?.scheduledDate.toISOString().slice(0, 10) ?? null
        const activity = member.workout.completedActivityId
          ? visibleActivities.get(member.workout.completedActivityId)
          : null
        workouts.push({
          id: member.workoutId,
          planId: plan.id,
          revisionId: revision.id,
          name: canonical.definition.name,
          ...(snapshot.initialAssessment?.workoutId === member.workoutId
            ? { purpose: 'INITIAL_ASSESSMENT' as const }
            : {}),
          sport: canonical.definition.sport,
          definition: canonical.definition,
          date,
          timezone: member.timezone,
          status: completed
            ? 'completed'
            : member.cancelled && snapshot.skippedWorkoutIds?.includes(member.workoutId)
              ? 'skipped'
              : member.cancelled
                ? 'cancelled'
                : date < localToday
                  ? 'missed'
                  : 'planned',
          locked: !!member.workout.lockedAt,
          providerCancellationRequired: provider.cancellationRequired,
          providerRecoveryRequired: provider.recoveryRequired,
          ...(terminal
            ? {
                planOutcome:
                  plan.status === 'COMPLETED' ? ('Completed' as const) : ('Canceled' as const),
              }
            : {}),
          editable:
            plan.status === 'ACTIVE' &&
            !completed &&
            !member.workout.lockedAt &&
            !member.cancelled &&
            date >= localToday &&
            today <= snapshot.detailWindow.endDate &&
            date >= snapshot.detailWindow.startDate &&
            date <= snapshot.detailWindow.endDate,
          movedFrom:
            previousDate && (previousDate !== date || previous?.timezone !== member.timezone)
              ? previousDate
              : null,
          minDate:
            today > snapshot.detailWindow.startDate ? today : snapshot.detailWindow.startDate,
          maxDate: snapshot.detailWindow.endDate,
          activity: activity
            ? { id: activity.id, title: activity.activityTitle ?? activity.sportType }
            : null,
        })
      }
    }
    const datedActivities = activities.map((a) => {
      const zone = timezone
      return {
        id: a.id,
        title: a.activityTitle ?? a.sportType,
        date: calendarToday(zone, a.startedAt),
        timezone: zone,
        linkedWorkoutId: a.plannedWorkout?.id ?? a.goalAssessment?.id ?? null,
      }
    })
    // Deduplicate a linked activity only when its completed prescription is
    // already shown on that same local day. A delayed run still occupies its
    // actual training day, even if its prescription is outside the visible range.
    const dailyActivities = datedActivities.filter(
      (activity) =>
        !workouts.some(
          (workout) =>
            workout.id === activity.linkedWorkoutId &&
            workout.date === activity.date &&
            workout.activity?.id === activity.id,
        ),
    )
    const paused = plans.find((plan) => plan.status === 'PAUSED')
    const pauses = plans.flatMap((plan) =>
      (plan.pauses ?? []).map((period) => pausePeriod(period, timezone)),
    )
    return {
      date,
      view: query.view,
      timezone,
      preferredTimezone,
      today,
      hasPlan: !!paused || plans.some((plan) => plan.status === 'ACTIVE'),
      ...(paused ? { pausedPlanId: paused.id } : {}),
      ...(pauses.length ? { pauses } : {}),
      ...(assessments.some(
        (assessment) =>
          !assessment.setup.goal?.archived &&
          ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'].includes(assessment.status),
      )
        ? {
            assessmentStatus: assessments.some(
              (assessment) =>
                !assessment.setup.goal?.archived &&
                ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'].includes(assessment.status) &&
                (assessment.status !== 'READY_TO_PLAN' ||
                  !assessment.activityId ||
                  !visibleActivities.has(assessment.activityId)),
            )
              ? ('in_progress' as const)
              : ('recorded' as const),
          }
        : {}),
      days: range.dates.map((date) => {
        const scheduled = workouts.filter((w) => w.date === date)
        const saved = dailyActivities.filter((a) => a.date === date)
        return {
          date,
          workouts: scheduled,
          activities: saved,
          rest:
            !scheduled.some((w) => w.status !== 'cancelled') &&
            !saved.length &&
            windows.some((w) => date >= w.startDate && date <= w.endDate),
        }
      }),
    }
  })
}

export async function rescheduleCalendarWorkout(
  owner: OwnerContext,
  input: unknown,
  now = new Date(),
) {
  const userId = ownerId(owner)
  const command = rescheduleWorkoutSchema.parse(input)
  return planTransaction(async (tx) => {
    const plan = await tx.trainingPlan.findFirst({ where: ownedIdWhere(owner, command.planId) })
    if (!plan) throw new OwnedResourceNotFoundError()
    assertActivePlan(plan)
    if (plan.currentRevisionId !== command.expectedRevisionId) throw new PlanConflictError()
    const base = await tx.planRevision.findFirst({
      where: ownedWhere(owner, { id: command.expectedRevisionId, planId: plan.id }),
      include: {
        sourceDraft: { select: { validatedGoalUpdatedAt: true } },
        workouts: { include: { workout: true } },
      },
    })
    if (!base) throw new OwnedResourceNotFoundError()
    const member = base.workouts.find((w) => w.workoutId === command.workoutId)
    if (!member) throw new OwnedResourceNotFoundError()
    const oldDate = member.scheduledDate.toISOString().slice(0, 10)
    if (
      member.cancelled ||
      member.workout.completedAt ||
      member.workout.lockedAt ||
      oldDate < calendarToday(member.timezone, now)
    )
      throw new CalendarEditError('Past, completed, locked or canceled sessions cannot be moved.')
    const snapshot = scheduleSnapshotSchema.parse(base.snapshot)
    const profile = await tx.athleteProfile.findUnique({
      where: { userId },
      select: { preferredTimezone: true },
    })
    const timezone = resolveAthleteTimezone(
      profile?.preferredTimezone,
      command.browserTimezone ?? command.timezone,
    )
    if (command.scheduledDate < calendarToday(timezone, now))
      throw new CalendarEditError('Choose today or a future date.')
    if (
      command.scheduledDate < snapshot.detailWindow.startDate ||
      command.scheduledDate > snapshot.detailWindow.endDate ||
      oldDate < snapshot.detailWindow.startDate ||
      oldDate > snapshot.detailWindow.endDate
    )
      throw new CalendarEditError(
        'Move sessions within the approved detail window. Refresh the plan to extend it.',
      )
    if (command.scheduledDate === oldDate && timezone === member.timezone) return base.id
    const workouts = base.workouts.map((w) => ({
      ...scheduledPlanWorkoutSchema.parse({
        workoutId: w.workoutId,
        scheduledDate:
          w.workoutId === command.workoutId
            ? command.scheduledDate
            : w.scheduledDate.toISOString().slice(0, 10),
        definition: w.definition,
        cancelled: w.cancelled,
      }),
      timezone: w.workoutId === command.workoutId ? timezone : w.timezone,
    }))
    return appendCalendarEdit(tx, owner, plan, base, workouts, snapshot, command.workoutId)
  })
}

type CalendarRevision = Prisma.PlanRevisionGetPayload<{
  include: {
    sourceDraft: { select: { validatedGoalUpdatedAt: true } }
    workouts: { include: { workout: true } }
  }
}>

/** Persist a human-approved calendar edit without rewriting any prior revision. */
export async function appendCalendarEdit(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  plan: { id: string; goalId: string | null; purpose: 'GOAL' | 'RUNNING_FITNESS' },
  base: CalendarRevision,
  workouts: HistoricalWorkout[],
  snapshot: z.infer<typeof scheduleSnapshotSchema>,
  workoutId: string,
) {
  const content = planContentSchema.parse({
    schemaVersion: snapshot.schemaVersion,
    macroPlan: snapshot.macroPlan,
    detailWindow: snapshot.detailWindow,
    workouts: workouts
      .filter((w) => w.workoutId === workoutId)
      .map((w) => ({
        workoutId: w.workoutId,
        scheduledDate: w.scheduledDate,
        definition: w.definition,
        cancelled: w.cancelled,
      })),
  })
  const constraints = snapshot.constraints
  const draft = await tx.planDraft.create({
    data: {
      userId: ownerId(owner),
      goalId: plan.goalId,
      purpose: plan.purpose,
      planId: plan.id,
      baseRevisionId: base.id,
      ...constraints,
      startDate: constraints.startDate ? new Date(`${constraints.startDate}T00:00:00Z`) : null,
      content,
      state: 'VALIDATED',
      validatedGoalUpdatedAt: base.sourceDraft.validatedGoalUpdatedAt,
    },
  })
  const next = await appendApprovedRevision(tx, owner, {
    planId: plan.id,
    goalId: plan.goalId,
    draftId: draft.id,
    parent: base,
    snapshot,
    workouts,
    knownIds: new Set(base.workouts.map((w) => w.workoutId)),
  })
  return next.id
}
