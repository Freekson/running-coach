import 'server-only'
import { preferredWorkoutFeedback } from './feedback-selection'
import { createHash } from 'node:crypto'
import type { Prisma, Activity, ActivityLap } from '@prisma/client'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import {
  keepPlanCalibrationSchema,
  saveWorkoutFeedbackSchema,
  workoutFeedbackSchema,
  type ObservedAssessment,
  type PlanAssessmentView,
  type PlanCalibrationContext,
} from '@/lib/plan-assessment'
import { estimateWorkout } from '@/lib/workout-estimate'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import {
  ownedIdWhere,
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { activityReadScope } from '@/server/activity/visibility'
import {
  planTransaction,
  assertActivePlan,
  PlanConflictError,
  PlanStateError,
} from '../transaction'
import { workoutCompletionAt } from '../completion'
import { calibrationGuidance } from './policy'
import { getPrismaClient } from '@/server/db/client'
import { resolvePrePlanAssessmentId } from './preplan-link'

const seconds = (value: bigint | null) =>
  value !== null && value > BigInt(0) && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value) / 1000
    : null
const positive = (value: number | null) =>
  value !== null && Number.isFinite(value) && value > 0 ? value : null
const hr = (value: number | null) => (value !== null && value > 0 && value <= 300 ? value : null)
type RecordedActivity = Pick<
  Activity,
  | 'id'
  | 'startedAt'
  | 'totalMs'
  | 'elapsedMs'
  | 'movingMs'
  | 'distanceMeters'
  | 'avgSpeedMps'
  | 'avgHrBpm'
  | 'maxHrBpm'
> & {
  laps: Pick<
    ActivityLap,
    'lapIndex' | 'distanceMeters' | 'timerMs' | 'elapsedMs' | 'avgHrBpm' | 'sourceRecordType'
  >[]
}

export function observedAssessment(
  workoutId: string,
  definition: unknown,
  activity: RecordedActivity,
  allowPartial = false,
): ObservedAssessment {
  const timer = seconds(activity.totalMs),
    elapsed = seconds(activity.elapsedMs)
  const duration = timer ?? elapsed
  const distance = activity.distanceMeters === null ? null : Number(activity.distanceMeters)
  const consistent =
    !(
      activity.movingMs !== null &&
      activity.elapsedMs !== null &&
      activity.movingMs > activity.elapsedMs
    ) && !(timer !== null && elapsed !== null && timer > elapsed)
  const paired =
    consistent &&
    duration !== null &&
    distance !== null &&
    distance > 0 &&
    distance / duration <= 15
  const speed = consistent
    ? positive(activity.avgSpeedMps === null ? null : Number(activity.avgSpeedMps))
    : null
  const expected = estimateWorkout(workoutDefinitionSchema.parse(definition)).durationSeconds
  const short = !expected.incomplete && duration !== null && duration < expected.min / 2
  const quality = [
    ...(duration === null ? ['missing_duration'] : []),
    ...(distance === null || distance <= 0 ? ['missing_distance'] : []),
    ...(!consistent || (duration !== null && distance !== null && distance / duration > 15)
      ? ['inconsistent_metrics']
      : []),
    ...(hr(activity.avgHrBpm) === null ? ['missing_heart_rate'] : []),
    ...(short ? ['shorter_than_prescribed'] : []),
  ]
  return {
    workoutId,
    activityId: activity.id,
    startedAt: activity.startedAt.toISOString(),
    source: 'GARMIN',
    durationSeconds: duration,
    durationBasis: timer !== null ? 'timer' : elapsed !== null ? 'elapsed' : 'unavailable',
    distanceMeters:
      distance !== null && Number.isFinite(distance) && distance >= 0 ? distance : null,
    paceSecondsPerKm: paired
      ? duration! / (distance! / 1000)
      : speed !== null && speed <= 15
        ? 1000 / speed
        : null,
    paceBasis: paired
      ? timer !== null
        ? 'timer_distance'
        : 'elapsed_distance'
      : speed !== null && speed <= 15
        ? 'recorded_speed'
        : 'unavailable',
    averageHrBpm: hr(activity.avgHrBpm),
    maxHrBpm: hr(activity.maxHrBpm),
    reliable: paired && (allowPartial || !short),
    quality,
    splits: activity.laps.slice(0, 20).map((lap) => ({
      index: lap.lapIndex,
      distanceMeters: lap.distanceMeters === null ? null : positive(Number(lap.distanceMeters)),
      durationSeconds: seconds(lap.timerMs) ?? seconds(lap.elapsedMs),
      averageHrBpm: hr(lap.avgHrBpm),
      source: lap.sourceRecordType === 'FIT_LAP' ? 'FIT lap' : 'Activity split',
    })),
  }
}

async function readState(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
  now: Date,
  revisionId?: string,
  includeUnassessed = false,
) {
  const userId = ownerId(owner)
  const plan = await tx.trainingPlan.findFirst({
    where: ownedIdWhere(owner, planUuidSchema.parse(planId)),
    include: {
      goal: { select: { archived: true } },
      goalAssessment: true,
      currentRevision: {
        include: {
          workouts: {
            include: { workout: true },
            orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
          },
        },
      },
    },
  })
  if (!plan) throw new OwnedResourceNotFoundError()
  const revision =
    revisionId && revisionId !== plan.currentRevisionId
      ? await tx.planRevision.findFirst({
          where: ownedWhere(owner, { planId, id: planUuidSchema.parse(revisionId) }),
          include: {
            workouts: {
              include: { workout: true },
              orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
            },
          },
        })
      : plan.currentRevision
  if (revisionId && !revision) throw new OwnedResourceNotFoundError()
  const snapshot = planSnapshotSchema.safeParse(revision?.snapshot)
  if (!snapshot.success || !revision) return null
  const assessmentId = await resolvePrePlanAssessmentId(tx, owner, {
    planId,
    goalId: plan.goalId,
    snapshot: revision.snapshot,
    linkedId: plan.goalAssessmentId,
  })
  const prePlan = assessmentId
    ? plan.goalAssessment?.id === assessmentId
      ? plan.goalAssessment
      : await tx.goalAssessment.findFirst({
          where: ownedWhere(owner, { id: assessmentId, setup: { goalId: plan.goalId } }),
        })
    : null
  const assessment =
    snapshot.data.initialAssessment ??
    (prePlan ? { selection: 'included' as const, workoutId: prePlan.id } : null)
  const assessmentForCalibration =
    assessment ??
    (includeUnassessed ? { selection: 'skipped' as const, workoutId: undefined } : null)
  if (!assessmentForCalibration) return null
  const syntheticAssessment = !assessment
  const selectedAssessment = assessmentForCalibration
  const rows = revision.workouts
  const skipped = new Set(snapshot.data.skippedWorkoutIds ?? [])
  const assessmentRow = rows.find((row) => row.workoutId === selectedAssessment.workoutId)
  const assessmentSkipped =
    selectedAssessment.selection === 'skipped' ||
    (!assessmentRow && !prePlan) ||
    !!assessmentRow?.cancelled ||
    (!!assessmentRow && skipped.has(assessmentRow.workoutId))
  const workoutByActivity = new Map<string, string>()
  for (const row of rows) {
    const activityId = row.workout.completedActivityId
    if (
      !row.cancelled &&
      !skipped.has(row.workoutId) &&
      workoutCompletionAt(row.workout) &&
      activityId
    )
      workoutByActivity.set(activityId, row.workoutId)
  }
  const activityIds = [...workoutByActivity.keys()]
  if (prePlan?.activityId) activityIds.push(prePlan.activityId)
  const scope = await activityReadScope(owner, tx)
  const activities = await tx.activity.findMany({
    where: {
      AND: [
        scope,
        {
          id: { in: activityIds },
          sourceProvider: 'GARMIN',
          sportType: 'RUNNING',
          startedAt: { lte: now },
        },
      ],
    },
    include: {
      laps: { orderBy: { lapIndex: 'asc' }, take: 20 },
      duplicateCandidatesAsFirst: { select: { secondActivityId: true } },
      duplicateCandidatesAsSecond: { select: { firstActivityId: true } },
    },
  })
  const savedFeedback = await tx.workoutFeedback.findMany({
    where: ownedWhere(owner, { activityId: { in: activityIds } }),
  })
  // Feedback describes the recorded activity. After a match is corrected, retain
  // its saved feedback but associate it only with the current workout. If the
  // current pairing has feedback of its own, prefer that explicit choice.
  const feedbackByActivity = new Map<string, (typeof savedFeedback)[number]>()
  for (const row of savedFeedback) {
    const currentWorkoutId = workoutByActivity.get(row.activityId)
    if (!currentWorkoutId) continue
    const previous = feedbackByActivity.get(row.activityId)
    const preferred = preferredWorkoutFeedback(
      previous ? [previous, row] : [row],
      currentWorkoutId,
      planId,
    )
    if (preferred) feedbackByActivity.set(row.activityId, preferred)
  }
  const feedbackRows = [
    ...[...feedbackByActivity.values()]
      .filter((row) => row.effort !== null || row.discomfort !== null || row.stoppedEarly !== null)
      .map((row) => ({
        ...row,
        workoutId: workoutByActivity.get(row.activityId)!,
      })),
    ...(prePlan?.activityId
      ? [
          {
            workoutId: prePlan.id,
            activityId: prePlan.activityId,
            effort: prePlan.effort,
            discomfort: prePlan.discomfort,
            stoppedEarly: prePlan.stoppedEarly,
          },
        ]
      : []),
  ]
  const acknowledgements = await tx.planRefinementState.findUnique({
    where: { userId_planId: { userId, planId } },
  })
  const byActivity = new Map(activities.map((activity) => [activity.id, activity]))
  const feedback = (workoutId: string, activityId: string) => {
    const row = feedbackRows.find(
      (item) => item.workoutId === workoutId && item.activityId === activityId,
    )
    return row
      ? workoutFeedbackSchema.parse({
          effort: row.effort,
          discomfort: row.discomfort,
          stoppedEarly: row.stoppedEarly,
        })
      : null
  }
  const observations: ObservedAssessment[] = []
  const seen = new Set<string>()
  const groups = new Map<string, string>()
  const group = (id: string): string => {
    const parent = groups.get(id)
    if (!parent || parent === id) return id
    const root = group(parent)
    groups.set(id, root)
    return root
  }
  for (const activity of activities) {
    const peers = [
      ...activity.duplicateCandidatesAsFirst.map((item) => item.secondActivityId),
      ...activity.duplicateCandidatesAsSecond.map((item) => item.firstActivityId),
    ]
    for (const peer of peers) groups.set(group(peer), group(activity.id))
  }
  const initialActivity = prePlan?.activityId ? byActivity.get(prePlan.activityId) : undefined
  if (prePlan && initialActivity) {
    seen.add(group(initialActivity.id))
    observations.push(observedAssessment(prePlan.id, prePlan.definition, initialActivity, true))
  }
  // Keep the assessment plus the most recent bounded set of logical sessions.
  const ordered = [...rows]
    .filter(
      (row) => row.workout.completedActivityId && byActivity.has(row.workout.completedActivityId),
    )
    .sort(
      (a, b) =>
        Number(b.workoutId === selectedAssessment.workoutId) -
          Number(a.workoutId === selectedAssessment.workoutId) ||
        b.scheduledDate.getTime() - a.scheduledDate.getTime() ||
        a.workoutId.localeCompare(b.workoutId),
    )
    .slice(0, 200)
  for (const row of ordered) {
    const activity = row.workout.completedActivityId
      ? byActivity.get(row.workout.completedActivityId)
      : undefined
    if (!activity || row.cancelled || skipped.has(row.workoutId) || seen.has(group(activity.id)))
      continue
    const peers = [
      ...activity.duplicateCandidatesAsFirst.map((item) => item.secondActivityId),
      ...activity.duplicateCandidatesAsSecond.map((item) => item.firstActivityId),
    ]
    seen.add(group(activity.id))
    const result = observedAssessment(row.workoutId, row.definition, activity)
    if (peers.length) result.quality.push('flagged_duplicate_group_counted_once')
    observations.push(result)
  }
  const result =
    observations.find((item) => item.workoutId === selectedAssessment.workoutId) ?? null
  const reliable = observations.filter((item) => item.reliable)
  const baseline = new Set([
    ...(snapshot.data.calibration?.activityIds ?? []),
    ...(acknowledgements?.acknowledgedActivityIds ?? []),
    ...(prePlan?.activityId ? [prePlan.activityId] : []),
  ])
  const lastReviewedRun = Math.max(
    -Infinity,
    ...observations
      .filter(
        (item) => baseline.has(item.activityId) || item.workoutId === selectedAssessment.workoutId,
      )
      .map((item) => Date.parse(item.startedAt)),
  )
  const newRuns = reliable.filter(
    (item) =>
      !baseline.has(item.activityId) &&
      Date.parse(item.startedAt) >= lastReviewedRun &&
      feedback(item.workoutId, item.activityId)?.stoppedEarly !== true,
  ).length
  const first = !assessmentSkipped && result?.reliable && !baseline.has(result.activityId)
  const stage = first ? ('assessment' as const) : ('follow_up' as const)
  const ids = [...new Set(reliable.map((item) => item.activityId))].sort().slice(0, 200)
  const active =
    plan.status === 'ACTIVE' && !plan.goal?.archived && revision.id === plan.currentRevisionId
  const available =
    active &&
    ((first && feedback(result.workoutId, result.activityId)?.stoppedEarly !== true) ||
      ((assessmentSkipped || !!result) && newRuns >= (baseline.size ? 2 : 3)))
  const evidenceKey = createHash('sha256')
    .update(JSON.stringify({ version: 'plan-calibration-v1', stage, activityIds: ids }))
    .digest('hex')
  const caution = observations.some(
    (item) =>
      !item.reliable ||
      item.quality.includes('shorter_than_prescribed') ||
      feedback(item.workoutId, item.activityId)?.effort === 'hard' ||
      feedback(item.workoutId, item.activityId)?.discomfort === true ||
      feedback(item.workoutId, item.activityId)?.stoppedEarly === true,
  )
  const view: PlanAssessmentView = {
    planId,
    revisionId: revision.id,
    active,
    selection: selectedAssessment.selection,
    workoutId: selectedAssessment.workoutId ?? null,
    status: assessmentSkipped
      ? 'skipped'
      : result
        ? result.reliable &&
          (prePlan || feedback(result.workoutId, result.activityId)?.stoppedEarly !== true)
          ? 'completed'
          : 'incomplete'
        : prePlan ||
            assessmentRow?.workout.completedActivityId ||
            assessmentRow?.workout.completedAt
          ? 'awaiting_match'
          : 'planned',
    result,
    feedback: result ? feedback(result.workoutId, result.activityId) : null,
    followUps: observations
      .filter((item) => item.workoutId !== selectedAssessment.workoutId)
      .slice(0, 3)
      .map((item) => ({ result: item, feedback: feedback(item.workoutId, item.activityId) })),
    refinement: {
      available: !!available,
      stage,
      confidence: first || reliable.length < 3 ? 'low' : 'moderate',
      evidenceKey,
      activityIds: ids,
      newRuns,
      caution,
    },
  }
  return {
    view,
    observations,
    feedbackRows,
    syntheticAssessment,
    visibleActivityIds: [...byActivity.keys()],
    baseline: [...baseline],
  }
}

export async function getPlanAssessment(
  owner: OwnerContext,
  planId: string,
  now = new Date(),
  revisionId?: string,
) {
  ownerId(owner)
  return planTransaction(
    async (tx) => (await readState(tx, owner, planId, now, revisionId))?.view ?? null,
  )
}

/** Internal revision provenance stays owner-private even when AI export is withheld. */
export async function calibrationProvenanceForApproval(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
) {
  const state = await readState(tx, owner, planId, new Date())
  if (!state?.view.active) return undefined
  return {
    policyVersion: 'plan-calibration-v1' as const,
    stage: state.view.refinement.stage,
    activityIds: state.view.refinement.activityIds,
  }
}

export async function listAvailablePlanRefinements(owner: OwnerContext) {
  ownerId(owner)
  const prisma = await getPrismaClient()
  const plans = await prisma.trainingPlan.findMany({
    where: ownedWhere(owner, {
      status: 'ACTIVE' as const,
      AND: [{ OR: [{ goalId: null }, { goal: { archived: false } }] }],
      OR: [
        { goalAssessmentId: { not: null } },
        { goal: { planSetups: { some: { assessments: { some: { status: 'PLAN_CREATED' } } } } } },
        {
          currentRevision: {
            is: {
              snapshot: {
                path: ['initialAssessment', 'policyVersion'],
                equals: 'initial-assessment-v1',
              },
            },
          },
        },
      ],
    }),
    select: { id: true, goal: { select: { name: true } } },
    orderBy: { updatedAt: 'desc' },
  })
  const views = await Promise.all(
    plans.map(async (plan) => ({
      name: plan.goal?.name ?? 'Running fitness',
      view: await getPlanAssessment(owner, plan.id),
    })),
  )
  return views
    .flatMap((item) =>
      item.view?.refinement.available ? [{ name: item.name, view: item.view }] : [],
    )
    .slice(0, 3)
}

export async function planCalibrationForExport(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
  consent: {
    recordedActivityMetrics: boolean
    activityHeartRate: boolean
    recordedLaps: boolean
    assessmentFeedback?: boolean
  },
  now: Date,
): Promise<PlanCalibrationContext | undefined> {
  const state = await readState(tx, owner, planId, now, undefined, true)
  if (!state || !state.view.active) return undefined
  const ref = state.view.refinement
  const observations = (consent.recordedActivityMetrics ? state.observations : [])
    .slice(0, 20)
    .map((item) => ({
      ...item,
      quality: consent.activityHeartRate
        ? item.quality
        : item.quality.filter((note) => note !== 'missing_heart_rate'),
      averageHrBpm: consent.activityHeartRate ? item.averageHrBpm : null,
      maxHrBpm: consent.activityHeartRate ? item.maxHrBpm : null,
      splits: consent.recordedLaps
        ? item.splits.map((lap) => ({
            ...lap,
            averageHrBpm: consent.activityHeartRate ? lap.averageHrBpm : null,
          }))
        : [],
    }))
  const feedback = consent.assessmentFeedback
    ? state.feedbackRows
        .filter((row) => state.visibleActivityIds.includes(row.activityId))
        .map((row) => ({
          workoutId: row.workoutId,
          activityId: row.activityId,
          ...workoutFeedbackSchema.parse({
            effort: row.effort,
            discomfort: row.discomfort,
            stoppedEarly: row.stoppedEarly,
          }),
        }))
        .sort(
          (a, b) =>
            a.activityId.localeCompare(b.activityId) || a.workoutId.localeCompare(b.workoutId),
        )
    : undefined
  if ((!observations.length || state.syntheticAssessment) && !feedback?.length) return undefined
  const stage = consent.recordedActivityMetrics ? ref.stage : 'follow_up'
  const activityIds = consent.recordedActivityMetrics ? ref.activityIds : []
  const evidenceKey = createHash('sha256')
    .update(
      JSON.stringify({
        version: 'plan-calibration-export-v1',
        stage,
        activityIds,
        observations,
        feedback,
      }),
    )
    .digest('hex')
  return {
    policyVersion: 'plan-calibration-v1',
    stage,
    confidence: consent.recordedActivityMetrics ? ref.confidence : 'low',
    evidenceKey,
    activityIds,
    observations,
    ...(feedback ? { feedback } : {}),
    guidance: calibrationGuidance,
  }
}

export async function calibrationMustStayConservative(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
  now = new Date(),
) {
  const state = await readState(tx, owner, planId, now)
  if (!state) return false
  return (
    state.view.refinement.caution || state.observations.filter((item) => item.reliable).length < 3
  )
}

async function lockActivePlan(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
  revisionId: string,
) {
  const userId = ownerId(owner)
  await tx.$queryRaw`SELECT id FROM training_plans WHERE user_id = ${userId}::uuid AND id = ${planId}::uuid FOR UPDATE`
  const plan = await tx.trainingPlan.findFirst({
    where: ownedIdWhere(owner, planId),
    include: { goal: { select: { archived: true } } },
  })
  if (!plan) throw new OwnedResourceNotFoundError()
  assertActivePlan(plan)
  if (plan.goal?.archived) throw new PlanStateError()
  if (plan.currentRevisionId !== revisionId) throw new PlanConflictError()
  return plan
}

export async function saveWorkoutFeedback(owner: OwnerContext, input: unknown) {
  const userId = ownerId(owner),
    command = saveWorkoutFeedbackSchema.parse(input)
  return planTransaction(async (tx) => {
    const plan = await lockActivePlan(tx, owner, command.planId, command.expectedRevisionId)
    const revision = await tx.planRevision.findFirst({
      where: ownedWhere(owner, { id: command.expectedRevisionId, planId: command.planId }),
      select: { snapshot: true },
    })
    const prePlanId = await resolvePrePlanAssessmentId(tx, owner, {
      planId: command.planId,
      goalId: plan.goalId,
      snapshot: revision?.snapshot,
      linkedId: plan.goalAssessmentId,
    })
    const prePlan =
      prePlanId === command.workoutId
        ? await tx.goalAssessment.findFirst({
            where: {
              userId,
              id: command.workoutId,
              setup: { goalId: plan.goalId },
              activityId: command.activityId,
              status: 'PLAN_CREATED',
            },
          })
        : null
    const member = prePlan
      ? null
      : await tx.planRevisionWorkout.findFirst({
          where: ownedWhere(owner, {
            planId: command.planId,
            revisionId: command.expectedRevisionId,
            workoutId: command.workoutId,
            cancelled: false,
          }),
          include: { workout: true },
        })
    if (!prePlan && (!member || member.workout.completedActivityId !== command.activityId))
      throw new OwnedResourceNotFoundError()
    const activity = await tx.activity.findFirst({
      where: {
        AND: [
          await activityReadScope(owner, tx),
          { id: command.activityId, sourceProvider: 'GARMIN', sportType: 'RUNNING' },
        ],
      },
    })
    if (!activity) throw new OwnedResourceNotFoundError()
    if (prePlan) {
      await tx.goalAssessment.update({
        where: { userId_id: { userId, id: prePlan.id } },
        data: command.feedback ?? { effort: null, discomfort: null, stoppedEarly: null },
      })
      return
    }
    const where = {
      userId_workoutId_activityId: {
        userId,
        workoutId: command.workoutId,
        activityId: command.activityId,
      },
    }
    if (!command.feedback) {
      // An empty current-pair record prevents feedback from an older plan or
      // pairing from reappearing, while preserving that plan's saved history.
      await tx.workoutFeedback.deleteMany({
        where: ownedWhere(owner, { planId: command.planId, activityId: command.activityId }),
      })
      await tx.workoutFeedback.create({
        data: {
          userId,
          planId: command.planId,
          workoutId: command.workoutId,
          activityId: command.activityId,
          effort: null,
          discomfort: null,
          stoppedEarly: null,
        },
      })
    } else
      await tx.workoutFeedback.upsert({
        where,
        create: {
          userId,
          planId: command.planId,
          workoutId: command.workoutId,
          activityId: command.activityId,
          ...command.feedback,
        },
        update: command.feedback,
      })
  })
}

export async function keepCurrentPlan(owner: OwnerContext, input: unknown) {
  const userId = ownerId(owner),
    command = keepPlanCalibrationSchema.parse(input)
  return planTransaction(async (tx) => {
    await lockActivePlan(tx, owner, command.planId, command.expectedRevisionId)
    const state = await readState(tx, owner, command.planId, new Date())
    if (!state) throw new PlanStateError()
    const existing = await tx.planRefinementState.findUnique({
      where: { userId_planId: { userId, planId: command.planId } },
    })
    if (existing?.evidenceKey === command.evidenceKey) return
    if (
      !state.view.refinement.available ||
      state.view.refinement.evidenceKey !== command.evidenceKey
    )
      throw new PlanConflictError()
    const data = {
      evidenceKey: command.evidenceKey,
      acknowledgedActivityIds: [
        ...new Set([...state.view.refinement.activityIds, ...state.baseline]),
      ].slice(0, 200),
    }
    await tx.planRefinementState.upsert({
      where: { userId_planId: { userId, planId: command.planId } },
      create: { userId, planId: command.planId, ...data },
      update: data,
    })
  })
}
