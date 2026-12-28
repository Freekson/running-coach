import 'server-only'

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { goalInputSchema } from '@/lib/goals'
import { healthLocalDay } from '@/lib/health-history'
import { normalizeMeasurementSystem } from '@/lib/measurement-system'
import { planConstraintDefaults, planConstraintsSchema } from '@/lib/plan-constraints'
import {
  exportSelectionSchema,
  openExportSchema,
  type ExportArtifact,
  type ExportSetup,
} from '@/lib/plan-export'
import {
  exchangeRequestSchema,
  EXCHANGE_LIMITS,
  type ExchangeRequest,
} from '@/schemas/plan-exchange.v1'
import { athleteReportSchema } from '@/schemas/training-context.v1'
import { trainingEvidenceSchema } from '@/schemas/training-context.v1'
import {
  assessRunningFitness,
  assertGoalFeasible,
  feasibilityGoalFromRecord,
} from '@/server/goals/feasibility'
import { macroPlanSchema } from '@/schemas/plan-content.v1'
import {
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { constraintsFromDraft, exchangeConstraintsFromDraft } from '../content'
import {
  planTransaction,
  requireDraft,
  requireDraftVersion,
  PlanConflictError,
  PlanStateError,
  RefreshWindowError,
  assertNoActivePlan,
  refreshablePlanStatus,
} from '../transaction'
import { buildTrainingEvidence, readTrainingEvidence } from './evidence'
import { createPlanExchangePackage, PLAN_EXCHANGE_OUTPUT_INSTRUCTIONS } from './package'
import {
  exchangeCompletionsAreCurrent,
  exchangeGoalIsCurrent,
  latestInitialAssessment,
} from './current'
import { readStoredActivityCoverage, readStoredRecovery } from './stored-context'
import { PlanExportValidationError } from './export-errors'
import { planCalibrationForExport } from '../assessment/service'
import { bindAssessmentSetup } from '../assessment/plan-setup'
import { resolvePrePlanAssessmentId } from '../assessment/preplan-link'
import { prePlanAssessmentContextSchema } from '@/lib/plan-assessment'
import { completedWorkoutOnPlanDay } from '../pause-period'
import {
  projectPrePlanObservation,
  readPrePlanActivity,
  usablePrePlanObservation,
} from '../assessment/preplan-observation'
import {
  assertAssessmentResolved,
  assertRequiredAssessment,
  assertSkippedAssessmentPublicationSettled,
} from '../assessment/skipped-publication'
import {
  readApprovedMacroStrategy,
  projectCommitment,
  projectMacroPlan,
  selectRefreshCommitments,
} from './refresh-context'

export async function openPlanExport(
  owner: OwnerContext,
  input: unknown,
  options?:
    | { initialOnly: true; preventDuplicate?: boolean }
    | { planId: string; expectedRevisionId: string },
): Promise<ExportSetup> {
  const userId = ownerId(owner)
  const { goalId, browserTimezone } = openExportSchema.parse(input)
  return planTransaction(async (tx) => {
    const goal = goalId
      ? await tx.goal.findFirst({ where: ownedWhere(owner, { id: goalId, archived: false }) })
      : null
    if (goalId && !goal) throw new OwnedResourceNotFoundError()
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    const initialOnly = options && 'initialOnly' in options
    if (initialOnly) await assertNoActivePlan(tx, owner)
    const selected = options && 'planId' in options ? options : null
    let plan = initialOnly
      ? null
      : await tx.trainingPlan.findFirst({
          where: ownedWhere(owner, {
            status: selected ? refreshablePlanStatus : ('ACTIVE' as const),
            goalId,
            ...(selected ? { id: selected.planId } : {}),
          }),
          orderBy: { updatedAt: 'desc' },
        })
    // Serialize update-draft creation per plan. The partial unique index below
    // is the final guard; this lock keeps two tabs from racing into a conflict.
    if (plan && !initialOnly) {
      await tx.$queryRaw`
        SELECT id
        FROM training_plans
        WHERE user_id = ${userId}::uuid AND id = ${plan.id}::uuid
        FOR UPDATE
      `
      plan = await tx.trainingPlan.findFirst({
        where: ownedWhere(owner, {
          id: plan.id,
          status: selected ? refreshablePlanStatus : ('ACTIVE' as const),
          goalId,
        }),
      })
    }
    const base = plan?.currentRevisionId
      ? await tx.planRevision.findFirst({
          where: ownedWhere(owner, { id: plan.currentRevisionId, planId: plan.id, goalId }),
        })
      : null
    if (selected && (!plan || !base)) throw new OwnedResourceNotFoundError()
    if (selected && base?.id !== selected.expectedRevisionId) throw new PlanConflictError()
    if (!base) await assertAssessmentResolved(tx, owner, goalId)
    if (!base) await assertSkippedAssessmentPublicationSettled(tx, owner, goalId)
    if (base)
      readApprovedMacroStrategy(
        z.object({ macroPlan: z.unknown() }).parse(base.snapshot).macroPlan,
        null,
      )
    const refreshConstraints = base
      ? planConstraintsSchema.parse(
          z.object({ constraints: z.unknown() }).parse(base.snapshot).constraints,
        )
      : null
    let draft = await tx.planDraft.findFirst({
      where: ownedWhere(owner, {
        goalId,
        state: { not: 'APPROVED' },
        ...(initialOnly || !base ? { planId: null, baseRevisionId: null } : { planId: plan!.id }),
      }),
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    })
    if (base && draft && draft.baseRevisionId !== base.id) {
      // A prior update draft is stale after another revision was approved.
      // Rebase that same workspace instead of creating a second draft.
      if (!refreshConstraints) throw new PlanStateError()
      draft = await tx.planDraft.update({
        where: { id: draft.id },
        data: {
          baseRevisionId: base.id,
          ...refreshConstraints,
          eventDate: refreshConstraints.eventDate ? new Date(refreshConstraints.eventDate) : null,
          startDate: refreshConstraints.startDate ? new Date(refreshConstraints.startDate) : null,
          state: 'DRAFT',
          content: Prisma.DbNull,
          approvalReceiptHash: null,
          validatedGoalUpdatedAt: null,
          version: { increment: 1 },
        },
      })
    }
    if (!draft) {
      const constraints = refreshConstraints ?? planConstraintDefaults(profile, browserTimezone)
      draft = await tx.planDraft.create({
        data: {
          userId,
          goalId,
          purpose: goalId ? 'GOAL' : 'RUNNING_FITNESS',
          planId: base ? plan!.id : null,
          baseRevisionId: base?.id ?? null,
          ...constraints,
          eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
          startDate: constraints.startDate ? new Date(constraints.startDate) : null,
        },
      })
    }
    if (!draft.baseRevisionId) await bindAssessmentSetup(tx, owner, goalId, draft.id)
    const feasibility = goal
      ? await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
          timezone: draft.timezone,
          goalId: goal.id,
        })
      : await assessRunningFitness(owner, tx, { timezone: draft.timezone })
    if (!draft.baseRevisionId)
      await assertRequiredAssessment(
        tx,
        owner,
        goalId,
        feasibility.assessment.assessmentRecommendation,
        draft.id,
      )
    const today = healthLocalDay(new Date().toISOString(), draft.timezone)
    const completedToday =
      plan?.status === 'PAUSED' &&
      base &&
      (await completedWorkoutOnPlanDay(tx, owner, plan.id, base.id, today))
    return {
      feasibilityContext: feasibility.context,
      runningBackground: feasibility.context.background,
      mode: base ? 'refresh' : 'initial',
      goalName: goal?.name ?? 'Running fitness',
      draftId: draft.id,
      version: draft.version,
      constraints: constraintsFromDraft(draft),
      measurementSystem: normalizeMeasurementSystem(profile?.measurementSystem),
      today,
      ...(completedToday ? { completedPlanDay: today } : {}),
    }
  })
}

/** All source reads and the issued snapshot share a serializable database view. No provider adapters. */
export async function issuePlanExport(
  owner: OwnerContext,
  input: unknown,
): Promise<ExportArtifact> {
  const userId = ownerId(owner)
  const selection = exportSelectionSchema.parse(input)
  if (selection.initialAssessment) throw new PlanExportValidationError('assessment_separate')
  return planTransaction(async (tx) => {
    const now = new Date()
    const draft = await requireDraft(tx, owner, selection.draftId)
    requireDraftVersion(draft, selection.expectedVersion)
    if (!draft.baseRevisionId) {
      await assertAssessmentResolved(tx, owner, draft.goalId)
      await assertSkippedAssessmentPublicationSettled(tx, owner, draft.goalId)
    }
    const goal = draft.goalId
      ? await tx.goal.findFirst({ where: ownedWhere(owner, { id: draft.goalId, archived: false }) })
      : null
    if (draft.goalId && !goal) throw new OwnedResourceNotFoundError()
    const constraints = constraintsFromDraft(draft)
    const timezone = constraints.timezone
    const exchangeConstraints = exchangeConstraintsFromDraft(draft)
    const today = healthLocalDay(now.toISOString(), timezone)
    const window = selection.allowedDetailWindow
    const windowDays = (Date.parse(window.endDate) - Date.parse(window.startDate)) / 86400000 + 1
    if (window.startDate < today) throw new PlanExportValidationError('start_date')
    if (windowDays < 14 || windowDays > 28) throw new PlanExportValidationError('window_length')
    // A legacy browser draft may contain an explicit novice selection that has
    // not reached the new profile field. It may tighten safety, never override
    // a stored novice report with an unverified claim of experience.
    const reportedNovice =
      selection.runningBackground === 'new_runner' ||
      selection.background?.experience === 'new_runner'
    const savedBackground = await tx.athleteProfile.findUnique({
      where: { userId },
      select: { runningBackground: true },
    })
    if (
      savedBackground?.runningBackground &&
      ((selection.runningBackground !== undefined &&
        selection.runningBackground !== savedBackground.runningBackground) ||
        (reportedNovice && savedBackground.runningBackground !== 'new_runner'))
    )
      throw new PlanExportValidationError('background_changed')
    const feasibilityOptions = {
      now,
      constraints: {
        ...constraints,
        startDate: draft.baseRevisionId ? constraints.startDate : window.startDate,
      },
      timezone,
      ...(reportedNovice ? { background: 'new_runner' as const } : {}),
    } as const
    const feasibility = goal
      ? await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
          ...feasibilityOptions,
          goalId: goal.id,
        })
      : await assessRunningFitness(owner, tx, feasibilityOptions)
    if (!draft.baseRevisionId)
      await assertRequiredAssessment(
        tx,
        owner,
        draft.goalId,
        feasibility.assessment.assessmentRecommendation,
        draft.id,
      )
    // Retain a known legacy report independently of future AI-sharing choices.
    if (feasibility.context.background === 'new_runner')
      await tx.athleteProfile.upsert({
        where: { userId },
        create: { userId, runningBackground: 'new_runner' },
        update: { runningBackground: 'new_runner' },
      })
    if (!draft.baseRevisionId) {
      if (constraints.startDate && window.startDate < constraints.startDate)
        throw new PlanExportValidationError('strategy_start')
    }
    if (constraints.eventDate && window.endDate > constraints.eventDate)
      throw new PlanExportValidationError('goal_date')
    const consent = {
      ...selection.consent,
      assessmentFeedback: true,
      activityHeartRate:
        selection.consent.recordedActivityMetrics && selection.consent.activityHeartRate,
      recordedLaps: selection.consent.recordedActivityMetrics && selection.consent.recordedLaps,
      limitationsOrFatigue:
        selection.consent.athleteReport && selection.consent.limitationsOrFatigue,
    }
    const coverage = await readStoredActivityCoverage(tx, owner, timezone, now)
    const evidenceOptions = {
      timezone,
      now,
      coverage,
      includeHeartRate: consent.activityHeartRate,
      includeLaps: consent.recordedLaps,
    }
    const evidence = consent.recordedActivityMetrics
      ? await readTrainingEvidence(owner, evidenceOptions, tx)
      : buildTrainingEvidence(owner, [], {
          ...evidenceOptions,
          coverage: { ...coverage, status: 'unknown', completeWindows: [] },
        })
    // Coverage stays inspectable even when observations are withheld. Totals remain null.
    if (!consent.recordedActivityMetrics) evidence.activityHistoryCoverage = coverage
    const profile = await tx.athleteProfile.findUnique({
      where: { userId },
      select: { measurementSystem: true, experienceLevel: true, updatedAt: true },
    })
    // BEGINNER is also a legacy database default, not an explicit running report.
    const savedExperience =
      consent.athleteReport &&
      profile &&
      ['INTERMEDIATE', 'ADVANCED'].includes(profile.experienceLevel) &&
      profile.updatedAt instanceof Date &&
      Number.isFinite(profile.updatedAt.getTime()) &&
      profile.updatedAt <= now
        ? {
            value: `Saved training experience level: ${profile.experienceLevel.toLowerCase()}. This profile setting does not establish recent running frequency or first-ever status.`,
            provenance: {
              source: 'ATHLETE' as const,
              quality: 'reported' as const,
              observedAt: profile.updatedAt.toISOString(),
              period: {
                startDate: healthLocalDay(profile.updatedAt.toISOString(), timezone),
                endDate: healthLocalDay(profile.updatedAt.toISOString(), timezone),
              },
            },
          }
        : undefined
    const provenance = {
      source: 'ATHLETE' as const,
      quality: 'reported' as const,
      observedAt: now.toISOString(),
      period: { startDate: today, endDate: today },
    }
    const background = consent.athleteReport
      ? (selection.background ??
        (savedExperience ? { experience: 'unknown', firstWorkoutEver: null } : undefined))
      : undefined
    const report = background
      ? athleteReportSchema.parse({
          experience: background.experience,
          firstWorkoutEver: background.firstWorkoutEver,
          provenance,
          ...(savedExperience ? { previousExperience: savedExperience } : {}),
          ...Object.fromEntries(
            (
              [
                'previousExperience',
                'easyEffort',
                'crossTraining',
                'preferredWorkoutTypes',
                'limitationsOrFatigue',
              ] as const
            )
              .filter(
                (key) =>
                  background[key] &&
                  (key !== 'limitationsOrFatigue' || consent.limitationsOrFatigue),
              )
              .map((key) => [key, { value: background[key], provenance }]),
          ),
          ...(background.raceOrTestResults
            ? { raceOrTestResults: background.raceOrTestResults.map((r) => ({ ...r, provenance })) }
            : {}),
        })
      : undefined
    if (background?.raceOrTestResults?.some((r) => r.date > today))
      throw new PlanExportValidationError('future_result')
    const priorPlans = await tx.planRevision.count({ where: ownedWhere(owner, {}) })
    const refreshPlan =
      draft.baseRevisionId && draft.planId
        ? await tx.trainingPlan.findFirst({
            where: ownedWhere(owner, { id: draft.planId, goalId: draft.goalId }),
          })
        : null
    const refreshBase =
      refreshPlan && draft.baseRevisionId
        ? await tx.planRevision.findFirst({
            where: ownedWhere(owner, { id: draft.baseRevisionId, planId: refreshPlan.id }),
          })
        : null
    const prePlanId =
      refreshPlan && refreshBase
        ? await resolvePrePlanAssessmentId(tx, owner, {
            planId: refreshPlan.id,
            goalId: draft.goalId,
            snapshot: refreshBase.snapshot,
            linkedId: refreshPlan.goalAssessmentId,
          })
        : null
    const assessmentSession =
      draft.baseRevisionId && !draft.planId
        ? null
        : !draft.baseRevisionId
          ? await latestInitialAssessment(tx, owner, draft.goalId, draft.id)
          : await tx.goalAssessment.findFirst({
              where: ownedWhere(owner, {
                setup: { goalId: draft.goalId },
                status: { in: ['READY_TO_PLAN', 'PLAN_CREATED', 'SKIPPED'] },
                ...(draft.baseRevisionId && draft.planId
                  ? prePlanId
                    ? { id: prePlanId }
                    : { plan: { id: draft.planId } }
                  : {}),
              }),
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            })
    const prePlanAssessment =
      assessmentSession && ['READY_TO_PLAN', 'PLAN_CREATED'].includes(assessmentSession.status)
        ? assessmentSession
        : null
    const assessmentSkipped = assessmentSession?.status === 'SKIPPED'
    const assessmentActivity = prePlanAssessment
      ? await readPrePlanActivity(tx, owner, prePlanAssessment.activityId)
      : null
    const assessmentResult = usablePrePlanObservation(assessmentActivity)
    const observed = projectPrePlanObservation(assessmentResult, consent)
    const prePlanContext = prePlanAssessment
      ? prePlanAssessmentContextSchema.parse({
          policyVersion: 'initial-assessment-v2',
          assessmentRecorded: true,
          confidence: 'low',
          ...(consent.athleteReport && prePlanAssessment.continuousRunning
            ? { continuousRunning: prePlanAssessment.continuousRunning }
            : {}),
          ...(observed ? { observation: observed } : {}),
          ...(consent.assessmentFeedback && assessmentActivity
            ? {
                feedback: {
                  effort: prePlanAssessment.effort,
                  discomfort: prePlanAssessment.discomfort,
                  stoppedEarly: prePlanAssessment.stoppedEarly,
                },
              }
            : {}),
          guidance: [
            'One easy session provides low-confidence starting evidence only.',
            'A shorter or run-walk result is useful; it is not a failure or a continuous-running claim.',
            'No threshold, race prediction, VO2max or exact personal zones can be inferred.',
          ],
        })
      : undefined
    const common = {
      schemaVersion: goal ? 2 : 3,
      ...(goal ? {} : { purpose: 'RUNNING_FITNESS' }),
      requestId: randomUUID(),
      generatedAt: now.toISOString(),
      athleteLocalDate: today,
      timezone,
      measurementSystem: normalizeMeasurementSystem(profile?.measurementSystem),
      goal: goal
        ? goalInputSchema.parse({
            name: goal.name,
            type: goal.type,
            distanceMeters: goal.distanceMeters?.toNumber() ?? null,
            targetTimeSeconds: goal.targetTimeSeconds,
            targetCount: goal.targetCount,
            measurementWindow: goal.measurementWindow,
            durationWeeks: goal.durationWeeks,
            surface: goal.surface,
            elevationGainM: goal.elevationGainM,
          })
        : null,
      draft: { draftId: draft.id, version: draft.version, constraints: exchangeConstraints },
      allowedDetailWindow: window,
      lockedDates: [] as string[],
      consent,
      trainingContext: {
        ...evidence,
        schemaVersion: 1,
        lifecycle: {
          firstPlanForAthlete: priorPlans === 0,
          firstWorkoutInPlan: draft.baseRevisionId === null,
        },
        ...(report ? { athleteReport: report } : {}),
        goalFeasibility:
          prePlanAssessment || assessmentSkipped
            ? {
                ...feasibility.assessment,
                assessmentRecommendation: 'not_indicated' as const,
                message: prePlanAssessment
                  ? 'The initial assessment is already recorded. Use it as low-confidence starting evidence.'
                  : 'No assessment was recorded. Use the available current evidence.',
              }
            : consent.athleteReport && consent.recordedActivityMetrics
              ? feasibility.assessment
              : {
                  ...feasibility.assessment,
                  assessmentRecommendation: 'not_indicated',
                  message:
                    'Use conservative progression and review the target against your current training.',
                  reasons: [],
                  progression: [
                    'Progress gradually; do not force a target deadline. Withheld context is not evidence of beginner status.',
                  ],
                  alternatives: [],
                  confidence: 'low',
                },
        ...(consent.recovery
          ? { recoveryContext: await readStoredRecovery(tx, owner, timezone, now) }
          : {}),
        ...(prePlanContext ? { prePlanAssessment: prePlanContext } : {}),
      },
    }
    let request: ExchangeRequest
    if (draft.baseRevisionId && draft.planId) {
      const plan = await tx.trainingPlan.findFirst({
        where: ownedWhere(owner, { id: draft.planId, goalId: draft.goalId }),
      })
      if (!plan || plan.currentRevisionId !== draft.baseRevisionId) throw new PlanConflictError()
      const base = await tx.planRevision.findFirst({
        where: ownedWhere(owner, {
          id: draft.baseRevisionId,
          planId: plan.id,
          goalId: draft.goalId,
        }),
      })
      if (!base) throw new OwnedResourceNotFoundError()
      const approvedConstraints = planConstraintsSchema.parse(
        z.object({ constraints: z.unknown() }).parse(base.snapshot).constraints,
      )
      const approvedImmutableConstraints = {
        startDate: approvedConstraints.startDate,
        eventDate: approvedConstraints.eventDate ?? null,
        timezone: approvedConstraints.timezone,
      }
      const requestedImmutableConstraints = {
        startDate: constraints.startDate,
        eventDate: constraints.eventDate ?? null,
        timezone: constraints.timezone,
      }
      if (
        JSON.stringify(approvedImmutableConstraints) !==
        JSON.stringify(requestedImmutableConstraints)
      )
        throw new PlanConflictError()
      const snapshot = z
        .object({ macroPlan: macroPlanSchema, detailWindow: z.unknown() })
        .parse(base.snapshot)
      readApprovedMacroStrategy(snapshot.macroPlan, null)
      if (window.startDate < snapshot.macroPlan.startDate)
        throw new RefreshWindowError(snapshot.macroPlan.startDate, window.endDate)
      const storedRows = await tx.planRevisionWorkout.findMany({
        where: ownedWhere(owner, { revisionId: base.id, planId: plan.id }),
        include: { workout: true },
        orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
      })
      const rows = storedRows.filter((row) => !row.workout.removedByPause)
      const { required, history } = selectRefreshCommitments(rows, window, timezone, now)
      const workouts = required.map((row) =>
        projectCommitment(row, consent.recordedActivityMetrics),
      )
      const lockedDates = [
        ...new Set(
          workouts
            .filter((w) => w.lockedAt || w.completedAt)
            .map((w) => w.scheduledDate)
            .filter((date) => date >= window.startDate && date <= window.endDate),
        ),
      ]
      const calibration = await planCalibrationForExport(tx, owner, plan.id, consent, now)
      request = exchangeRequestSchema.parse({
        ...common,
        mode: 'refresh',
        lockedDates,
        trainingContext: {
          ...common.trainingContext,
          ...(calibration ? { planCalibration: calibration } : {}),
          lifecycle: { firstPlanForAthlete: false, firstWorkoutInPlan: false },
        },
        currentApprovedRevision: {
          planId: plan.id,
          revisionId: base.id,
          revisionNumber: base.revisionNumber,
          macroPlan: projectMacroPlan(snapshot.macroPlan),
          detailWindow: snapshot.detailWindow,
          workouts,
          commitmentsCoverage: required.length === rows.length ? 'complete' : 'partial',
          omittedHistoricalCommitments: rows.length - required.length,
          narrativePolicy: 'withheld',
        },
        allowedWorkoutIds: workouts
          .filter(
            (w) =>
              !w.cancelled &&
              !w.completedAt &&
              !w.lockedAt &&
              w.scheduledDate > healthLocalDay(now.toISOString(), w.timezone) &&
              w.scheduledDate >= window.startDate &&
              w.scheduledDate <= window.endDate &&
              !lockedDates.includes(w.scheduledDate),
          )
          .map((w) => w.workoutId),
        allowedCreateWorkoutIds: Array.from({ length: 28 }, () => randomUUID()),
      })
      // Required commitments must fit. Add the newest past sessions only while
      // both JSON and prompt fit; omitted history stays unchanged in the database.
      exportArtifact(request)
      for (const row of history) {
        if (request.mode !== 'refresh') throw new PlanStateError()
        const selected = [
          ...request.currentApprovedRevision.workouts,
          projectCommitment(row, consent.recordedActivityMetrics),
        ].sort(
          (a, b) =>
            a.scheduledDate.localeCompare(b.scheduledDate) ||
            a.workoutId.localeCompare(b.workoutId),
        )
        const candidate = exchangeRequestSchema.parse({
          ...request,
          currentApprovedRevision: {
            ...request.currentApprovedRevision,
            workouts: selected,
            commitmentsCoverage: selected.length === rows.length ? 'complete' : 'partial',
            omittedHistoricalCommitments: rows.length - selected.length,
          },
        })
        try {
          exportArtifact(candidate)
        } catch (error) {
          if (
            error instanceof z.ZodError &&
            error.issues.every(
              (issue) =>
                issue.path.length === 0 &&
                ['Request package exceeds byte limit', 'Copy prompt exceeds byte limit'].includes(
                  issue.message,
                ),
            )
          )
            break
          throw error
        }
        request = candidate
      }
    } else {
      request = exchangeRequestSchema.parse({
        ...common,
        mode: 'initial',
        ...(assessmentSkipped
          ? { assessmentChoice: 'skipped' as const }
          : !prePlanAssessment && selection.initialAssessment !== undefined
            ? { assessmentChoice: selection.initialAssessment ? 'included' : 'skipped' }
            : {}),
      })
    }
    exportArtifact(request)
    const saved = await tx.planExchangeRequest.create({
      data: {
        id: request.requestId,
        userId,
        goalId: draft.goalId,
        draftId: draft.id,
        draftVersion: draft.version,
        schemaVersion: request.schemaVersion,
        generatedAt: now,
        snapshot: request,
      },
    })
    // Prisma/PostgreSQL JSON numeric serialization can normalize trailing precision.
    // Build both outputs from the stored representation used by subsequent imports.
    return {
      ...exportArtifact(saved.snapshot),
      sourceRevision: await exportSourceRevision(tx, owner, request.requestId),
    }
  })
}

async function exportSourceRevision(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  requestId: string,
) {
  const userId = ownerId(owner)
  const connection = await tx.integrationConnection.findUnique({
    where: { userId_provider: { userId, provider: 'GARMIN' } },
    select: { id: true, externalAccountId: true },
  })
  const profile = await tx.athleteProfile.findUnique({
    where: { userId },
    select: { measurementSystem: true, experienceLevel: true, runningBackground: true },
  })
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret || secret.length < 32) throw new Error('BETTER_AUTH_SECRET is required')
  return createHmac('sha256', secret)
    .update(JSON.stringify(['plan-export-source-v3', userId, requestId, connection, profile]))
    .digest('hex')
}

/** Recheck the cached request's owner, draft, dates and shared evidence before sharing it. */
export async function validatePlanExportArtifact(
  owner: OwnerContext,
  input: unknown,
  now = new Date(),
) {
  const command = z
    .strictObject({ requestId: z.uuid(), sourceRevision: z.string().regex(/^[a-f0-9]{64}$/) })
    .parse(input)
  return planTransaction(async (tx) => {
    const row = await tx.planExchangeRequest.findFirst({
      where: ownedWhere(owner, { id: command.requestId }),
    })
    if (!row) return null
    const latest = await tx.planExchangeRequest.findFirst({
      where: ownedWhere(owner, { draftId: row.draftId }),
      orderBy: { issuanceSequence: 'desc' },
      select: { id: true },
    })
    if (latest?.id !== row.id) return null
    const draft = await tx.planDraft.findFirst({
      where: ownedWhere(owner, {
        id: row.draftId,
        goalId: row.goalId,
        state: { not: 'APPROVED' },
        OR: [{ goalId: null }, { goal: { archived: false } }],
      }),
    })
    if (!draft || draft.version !== row.draftVersion) return null
    const snapshot = exchangeRequestSchema.parse(row.snapshot)
    const goal = row.goalId
      ? await tx.goal.findFirst({ where: ownedWhere(owner, { id: row.goalId, archived: false }) })
      : null
    if (row.goalId ? !goal || !exchangeGoalIsCurrent(snapshot, goal) : snapshot.schemaVersion !== 3)
      return null
    const today = healthLocalDay(now.toISOString(), snapshot.timezone)
    if (snapshot.allowedDetailWindow.startDate < today) return null
    let linkedAssessmentId: string | null = null
    if (draft.planId) {
      if (snapshot.mode !== 'refresh' || !draft.baseRevisionId) return null
      const plan = await tx.trainingPlan.findFirst({
        where: ownedWhere(owner, {
          id: draft.planId,
          goalId: draft.goalId,
          status: refreshablePlanStatus,
        }),
        select: { currentRevisionId: true, goalAssessmentId: true },
      })
      if (!plan || plan.currentRevisionId !== draft.baseRevisionId) return null
      const base = await tx.planRevision.findFirst({
        where: ownedWhere(owner, { id: draft.baseRevisionId, planId: draft.planId }),
        select: { snapshot: true },
      })
      if (!base) return null
      const rows = await tx.planRevisionWorkout.findMany({
        where: ownedWhere(owner, { revisionId: draft.baseRevisionId, planId: draft.planId }),
        include: { workout: true },
      })
      if (!exchangeCompletionsAreCurrent(snapshot, rows)) return null
      linkedAssessmentId = await resolvePrePlanAssessmentId(tx, owner, {
        planId: draft.planId,
        goalId: draft.goalId,
        snapshot: base.snapshot,
        linkedId: plan.goalAssessmentId,
      })
    } else {
      if (draft.baseRevisionId || snapshot.mode !== 'initial') return null
      const pending = await tx.goalAssessment.findFirst({
        where: ownedWhere(owner, {
          setup: { goalId: draft.goalId },
          status: { in: ['PENDING', 'NO_DATA', 'RECORDED'] },
        }),
        select: { id: true },
      })
      if (pending) return null
    }
    const sourceRevision = await exportSourceRevision(tx, owner, row.id)
    if (
      !timingSafeEqual(
        Buffer.from(sourceRevision, 'hex'),
        Buffer.from(command.sourceRevision, 'hex'),
      )
    )
      return null
    if (
      snapshot.mode === 'refresh' &&
      snapshot.currentApprovedRevision.narrativePolicy !== 'withheld'
    )
      return null
    const coverage = await readStoredActivityCoverage(tx, owner, snapshot.timezone, now)
    const options = {
      timezone: snapshot.timezone,
      now,
      coverage,
      includeHeartRate: snapshot.consent.activityHeartRate,
      includeLaps: snapshot.consent.recordedLaps,
    }
    const evidence = snapshot.consent.recordedActivityMetrics
      ? await readTrainingEvidence(owner, options, tx)
      : buildTrainingEvidence(owner, [], {
          ...options,
          coverage: { ...coverage, status: 'unknown', completeWindows: [] },
        })
    if (!snapshot.consent.recordedActivityMetrics) evidence.activityHistoryCoverage = coverage
    const issuedEvidence = trainingEvidenceSchema.parse(
      Object.fromEntries(
        Object.keys(trainingEvidenceSchema.shape).map((key) => [
          key,
          snapshot.trainingContext[key as keyof typeof trainingEvidenceSchema.shape],
        ]),
      ),
    )
    if (stableEvidence(evidence) !== stableEvidence(issuedEvidence)) return null
    if (snapshot.consent.recovery) {
      const recovery = await readStoredRecovery(tx, owner, snapshot.timezone, now)
      if (stableEvidence(recovery) !== stableEvidence(snapshot.trainingContext.recoveryContext))
        return null
    }
    const assessment = !draft.planId
      ? await latestInitialAssessment(tx, owner, draft.goalId, draft.id)
      : await tx.goalAssessment.findFirst({
          where: ownedWhere(owner, {
            setup: { goalId: draft.goalId },
            status: { in: ['READY_TO_PLAN', 'PLAN_CREATED', 'SKIPPED'] },
            ...(draft.planId
              ? linkedAssessmentId
                ? { id: linkedAssessmentId }
                : { plan: { id: draft.planId } }
              : {}),
          }),
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })
    const prePlan =
      assessment && ['READY_TO_PLAN', 'PLAN_CREATED'].includes(assessment.status)
        ? assessment
        : null
    const activity = prePlan ? await readPrePlanActivity(tx, owner, prePlan.activityId) : null
    const feedback =
      snapshot.consent.assessmentFeedback && prePlan && activity
        ? {
            effort: prePlan.effort,
            discomfort: prePlan.discomfort,
            stoppedEarly: prePlan.stoppedEarly,
          }
        : undefined
    const observation = projectPrePlanObservation(
      usablePrePlanObservation(activity),
      snapshot.consent,
    )
    const issuedAssessment = snapshot.trainingContext.prePlanAssessment
    if (
      !!prePlan !== !!issuedAssessment ||
      JSON.stringify(feedback) !== JSON.stringify(issuedAssessment?.feedback) ||
      JSON.stringify(observation) !== JSON.stringify(issuedAssessment?.observation) ||
      (snapshot.consent.athleteReport ? (prePlan?.continuousRunning ?? undefined) : undefined) !==
        (issuedAssessment?.continuousRunning ?? undefined)
    )
      return null
    if (draft.planId) {
      const calibration = await planCalibrationForExport(
        tx,
        owner,
        draft.planId,
        snapshot.consent,
        now,
      )
      if (calibration?.evidenceKey !== snapshot.trainingContext.planCalibration?.evidenceKey)
        return null
    }
    return { ...exportArtifact(snapshot), sourceRevision }
  })
}

/** Derived and unavailable timestamps describe projection time, not changed source data. */
function stableEvidence(value: unknown): string {
  function normalize(item: unknown): unknown {
    // PostgreSQL JSON can round insignificant trailing binary precision.
    if (typeof item === 'number' && Number.isFinite(item)) return Number(item.toPrecision(12))
    if (Array.isArray(item)) return item.map(normalize)
    if (!item || typeof item !== 'object') return item
    const record = item as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .filter(
          (key) =>
            !(
              key === 'observedAt' &&
              (record.source === 'DERIVED' || record.quality === 'unavailable')
            ),
        )
        .sort()
        .map((key) => [key, normalize(record[key])]),
    )
  }
  return JSON.stringify(normalize(value))
}

export function exportArtifact(request: unknown): ExportArtifact {
  const packet = createPlanExchangePackage(request)
  const json = JSON.stringify(packet)
  const prompt = `${PLAN_EXCHANGE_OUTPUT_INSTRUCTIONS}\nFollow the instructions in this complete request package:\n${json}`
  if (new TextEncoder().encode(prompt).byteLength > EXCHANGE_LIMITS.requestBytes)
    throw new z.ZodError([{ code: 'custom', path: [], message: 'Copy prompt exceeds byte limit' }])
  return {
    requestId: packet.request.requestId,
    json,
    bytes: new TextEncoder().encode(json).byteLength,
    prompt,
  }
}

/** Downstream import must load this owner-scoped snapshot, then recheck live draft/revision state. */
export async function getIssuedPlanExport(owner: OwnerContext, id: string) {
  ownerId(owner)
  z.uuid().parse(id)
  return planTransaction(async (tx) => {
    const row = await tx.planExchangeRequest.findFirst({ where: ownedWhere(owner, { id }) })
    if (!row) throw new OwnedResourceNotFoundError()
    const latest = await tx.planExchangeRequest.findFirst({
      where: ownedWhere(owner, { draftId: row.draftId }),
      orderBy: { issuanceSequence: 'desc' },
      select: { id: true },
    })
    if (latest?.id !== row.id) throw new PlanConflictError()
    const snapshot = exchangeRequestSchema.parse(row.snapshot)
    // Immutable snapshots issued before narrative filtering must be reissued;
    // reading one must not restore prior consent-bypassing approved-plan text.
    if (
      snapshot.mode === 'refresh' &&
      snapshot.currentApprovedRevision.narrativePolicy !== 'withheld'
    )
      throw new PlanConflictError()
    return snapshot
  })
}
