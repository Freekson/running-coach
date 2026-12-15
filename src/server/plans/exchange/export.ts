import 'server-only'

import { randomUUID } from 'node:crypto'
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
import { assertGoalFeasible, feasibilityGoalFromRecord } from '@/server/goals/feasibility'
import { macroPlanSchema } from '@/schemas/plan-content.v1'
import {
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { constraintsFromDraft } from '../content'
import {
  planTransaction,
  requireDraft,
  requireDraftVersion,
  PlanConflictError,
  PlanStateError,
  RefreshWindowError,
  ExistingApprovedPlanError,
} from '../transaction'
import { buildTrainingEvidence, readTrainingEvidence } from './evidence'
import { createPlanExchangePackage, PLAN_EXCHANGE_OUTPUT_INSTRUCTIONS } from './package'
import { readStoredActivityCoverage, readStoredRecovery } from './stored-context'
import { PlanExportValidationError } from './export-errors'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { initialAssessmentPrescription } from '../assessment/policy'
import { workoutCompletionAt } from '../completion'
import { planCalibrationForExport } from '../assessment/service'
import { prePlanAssessmentContextSchema } from '@/lib/plan-assessment'
import { readPrePlanObservation } from '../assessment/preplan-observation'
import { assertSkippedAssessmentPublicationSettled } from '../assessment/skipped-publication'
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
    const goal = await tx.goal.findFirst({
      where: ownedWhere(owner, { id: goalId, archived: false }),
    })
    if (!goal) throw new OwnedResourceNotFoundError()
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    const initialOnly = options && 'initialOnly' in options
    if (initialOnly && options.preventDuplicate) {
      const existing = await tx.trainingPlan.findFirst({
        where: ownedWhere(owner, {
          goalId,
          status: 'ACTIVE' as const,
          currentRevisionId: { not: null },
        }),
        select: { id: true },
      })
      if (existing) throw new ExistingApprovedPlanError()
    }
    const selected = options && 'planId' in options ? options : null
    const plan = initialOnly
      ? null
      : await tx.trainingPlan.findFirst({
          where: ownedWhere(owner, {
            status: 'ACTIVE' as const,
            goalId,
            ...(selected ? { id: selected.planId } : {}),
          }),
          orderBy: { updatedAt: 'desc' },
        })
    const base = plan?.currentRevisionId
      ? await tx.planRevision.findFirst({
          where: ownedWhere(owner, { id: plan.currentRevisionId, planId: plan.id, goalId }),
        })
      : null
    if (selected && (!plan || !base)) throw new OwnedResourceNotFoundError()
    if (selected && base?.id !== selected.expectedRevisionId) throw new PlanConflictError()
    if (!base) await assertSkippedAssessmentPublicationSettled(tx, owner, goalId)
    if (base)
      readApprovedMacroStrategy(
        z.object({ macroPlan: z.unknown() }).parse(base.snapshot).macroPlan,
        null,
      )
    let draft = await tx.planDraft.findFirst({
      where: ownedWhere(owner, {
        goalId,
        state: { not: 'APPROVED' },
        baseRevisionId: base?.id ?? null,
        ...(initialOnly ? { planId: null } : {}),
      }),
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    })
    if (base && draft) {
      const saved = planConstraintsSchema.parse(
        z.object({ constraints: z.unknown() }).parse(base.snapshot).constraints,
      )
      if (
        JSON.stringify({ ...saved, eventDate: null }) !==
        JSON.stringify({ ...constraintsFromDraft(draft), eventDate: null })
      )
        draft = null
    }
    if (!draft) {
      const constraints = base
        ? planConstraintsSchema.parse(
            z.object({ constraints: z.unknown() }).parse(base.snapshot).constraints,
          )
        : planConstraintDefaults(profile, browserTimezone)
      draft = await tx.planDraft.create({
        data: {
          userId,
          goalId,
          planId: base ? plan!.id : null,
          baseRevisionId: base?.id ?? null,
          ...constraints,
          eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
          startDate: constraints.startDate ? new Date(constraints.startDate) : null,
        },
      })
    }
    const feasibility = await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
      timezone: draft.timezone,
      goalId: goal.id,
    })
    return {
      feasibilityContext: feasibility.context,
      runningBackground: feasibility.context.background,
      mode: base ? 'refresh' : 'initial',
      goalName: goal.name,
      draftId: draft.id,
      version: draft.version,
      constraints: constraintsFromDraft(draft),
      measurementSystem: normalizeMeasurementSystem(profile?.measurementSystem),
      today: healthLocalDay(new Date().toISOString(), draft.timezone),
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
  return planTransaction(async (tx) => {
    const now = new Date()
    const draft = await requireDraft(tx, owner, selection.draftId)
    requireDraftVersion(draft, selection.expectedVersion)
    if (!draft.baseRevisionId)
      await assertSkippedAssessmentPublicationSettled(tx, owner, draft.goalId)
    const goal = await tx.goal.findFirst({
      where: ownedWhere(owner, { id: draft.goalId, archived: false }),
    })
    if (!goal) throw new OwnedResourceNotFoundError()
    const constraints = constraintsFromDraft(draft)
    const timezone = constraints.timezone
    const today = healthLocalDay(now.toISOString(), timezone)
    const window = selection.allowedDetailWindow
    const windowDays = (Date.parse(window.endDate) - Date.parse(window.startDate)) / 86400000 + 1
    if (window.startDate < today) throw new PlanExportValidationError('start_date')
    if (draft.baseRevisionId && window.startDate === today)
      throw new PlanExportValidationError('refresh_start_date')
    if (windowDays < 14 || windowDays > 28) throw new PlanExportValidationError('window_length')
    // A legacy browser draft may contain an explicit novice selection that has
    // not reached the new profile field. It may tighten safety, never override
    // a stored novice report with an unverified claim of experience.
    const reportedNovice =
      selection.runningBackground === 'new_runner' ||
      selection.background?.experience === 'new_runner'
    const feasibility = await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
      now,
      constraints: {
        ...constraints,
        startDate: draft.baseRevisionId ? constraints.startDate : window.startDate,
      },
      timezone,
      goalId: goal.id,
      ...(reportedNovice ? { background: 'new_runner' } : {}),
    })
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
    const assessmentSession = draft.baseRevisionId
      ? null
      : await tx.goalAssessment.findFirst({
          where: ownedWhere(owner, {
            goalId: goal.id,
            status: { in: ['READY_TO_PLAN', 'SKIPPED'] },
          }),
          orderBy: { updatedAt: 'desc' },
        })
    const prePlanAssessment =
      assessmentSession?.status === 'READY_TO_PLAN' ? assessmentSession : null
    const assessmentSkipped = assessmentSession?.status === 'SKIPPED'
    const assessmentResult = prePlanAssessment
      ? await readPrePlanObservation(tx, owner, prePlanAssessment.activityId)
      : null
    const observed =
      consent.recordedActivityMetrics &&
      assessmentResult &&
      typeof assessmentResult === 'object' &&
      !Array.isArray(assessmentResult)
        ? assessmentResult
        : null
    const prePlanContext = prePlanAssessment
      ? prePlanAssessmentContextSchema.parse({
          policyVersion: 'initial-assessment-v2',
          assessmentRecorded: true,
          confidence: 'low',
          ...(consent.athleteReport && prePlanAssessment.continuousRunning
            ? { continuousRunning: prePlanAssessment.continuousRunning }
            : {}),
          ...(observed
            ? {
                observation: {
                  activityId: z.string().uuid().parse(observed.activityId),
                  startedAt: z.iso.datetime({ offset: true }).parse(observed.startedAt),
                  durationSeconds:
                    typeof observed.durationSeconds === 'number' ? observed.durationSeconds : null,
                  durationBasis: z
                    .enum(['timer', 'elapsed', 'unavailable'])
                    .parse(observed.durationBasis),
                  elapsedDurationSeconds:
                    typeof observed.elapsedDurationSeconds === 'number'
                      ? observed.elapsedDurationSeconds
                      : null,
                  movingDurationSeconds:
                    typeof observed.movingDurationSeconds === 'number'
                      ? observed.movingDurationSeconds
                      : null,
                  distanceMeters:
                    typeof observed.distanceMeters === 'number' ? observed.distanceMeters : null,
                  paceSecondsPerKm:
                    typeof observed.paceSecondsPerKm === 'number'
                      ? observed.paceSecondsPerKm
                      : null,
                  averageHrBpm:
                    consent.activityHeartRate && typeof observed.averageHrBpm === 'number'
                      ? observed.averageHrBpm
                      : null,
                  maxHrBpm:
                    consent.activityHeartRate && typeof observed.maxHrBpm === 'number'
                      ? observed.maxHrBpm
                      : null,
                  reliability: observed.reliability,
                  ...(consent.recordedLaps && Array.isArray(observed.splits)
                    ? {
                        splits: observed.splits.map((rawSplit) => {
                          const split = z
                            .object({
                              index: z.number().int().nonnegative(),
                              distanceMeters: z.number().nonnegative().nullable(),
                              durationSeconds: z.number().nonnegative().nullable(),
                              averageHrBpm: z.number().int().positive().max(300).nullable(),
                            })
                            .parse(rawSplit)
                          return {
                            ...split,
                            averageHrBpm: consent.activityHeartRate ? split.averageHrBpm : null,
                          }
                        }),
                      }
                    : {}),
                },
              }
            : {}),
          ...(selection.consent.assessmentFeedback && prePlanAssessment.activityId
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
      schemaVersion: 2,
      requestId: randomUUID(),
      generatedAt: now.toISOString(),
      athleteLocalDate: today,
      timezone,
      measurementSystem: normalizeMeasurementSystem(profile?.measurementSystem),
      goal: goalInputSchema.parse({
        name: goal.name,
        type: goal.type,
        distanceMeters: goal.distanceMeters?.toNumber() ?? null,
        targetTimeSeconds: goal.targetTimeSeconds,
        targetCount: goal.targetCount,
        measurementWindow: goal.measurementWindow,
        durationWeeks: goal.durationWeeks,
        surface: goal.surface,
        elevationGainM: goal.elevationGainM,
      }),
      draft: { draftId: draft.id, version: draft.version, constraints },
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
                  ? 'The optional initial assessment is already recorded. Use it as low-confidence starting evidence.'
                  : 'The optional assessment was skipped. Create a conservative plan from the available evidence.',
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
        where: ownedWhere(owner, { id: draft.baseRevisionId, planId: plan.id, goalId: goal.id }),
      })
      if (!base) throw new OwnedResourceNotFoundError()
      const approvedConstraints = planConstraintsSchema.parse(
        z.object({ constraints: z.unknown() }).parse(base.snapshot).constraints,
      )
      if (
        JSON.stringify({ ...approvedConstraints, eventDate: null }) !==
        JSON.stringify({ ...constraints, eventDate: null })
      )
        throw new PlanConflictError()
      const snapshot = z
        .object({ macroPlan: macroPlanSchema, detailWindow: z.unknown() })
        .parse(base.snapshot)
      readApprovedMacroStrategy(snapshot.macroPlan, null)
      if (window.startDate < snapshot.macroPlan.startDate)
        throw new RefreshWindowError(snapshot.macroPlan.startDate, window.endDate)
      const rows = await tx.planRevisionWorkout.findMany({
        where: ownedWhere(owner, { revisionId: base.id, planId: plan.id }),
        include: { workout: true },
        orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
      })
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
      const calibration = planSnapshotSchema.safeParse(base.snapshot).data?.initialAssessment
        ? await planCalibrationForExport(tx, owner, plan.id, consent, now)
        : undefined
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
      if (
        selection.initialAssessment &&
        !prePlanAssessment &&
        !assessmentSkipped &&
        feasibility.assessment.assessmentRecommendation !== 'optional_easy_session'
      )
        throw new PlanExportValidationError('assessment_not_indicated')
      if (selection.initialAssessment && !prePlanAssessment && !assessmentSkipped) {
        const existing = await tx.trainingPlan.findMany({
          where: ownedWhere(owner, { status: 'ACTIVE' as const }),
          include: { currentRevision: { include: { workouts: { include: { workout: true } } } } },
        })
        const pending = existing.some((plan) => {
          const snapshot = planSnapshotSchema.safeParse(plan.currentRevision?.snapshot).data
          const id = snapshot?.initialAssessment?.workoutId
          return (
            id &&
            !snapshot?.skippedWorkoutIds?.includes(id) &&
            plan.currentRevision?.workouts.some(
              (row) => row.workoutId === id && !row.cancelled && !workoutCompletionAt(row.workout),
            )
          )
        })
        if (pending) throw new PlanExportValidationError('assessment_already_planned')
      }
      request = exchangeRequestSchema.parse({
        ...common,
        mode: 'initial',
        ...(assessmentSkipped
          ? { assessmentChoice: 'skipped' as const }
          : !prePlanAssessment && selection.initialAssessment !== undefined
            ? { assessmentChoice: selection.initialAssessment ? 'included' : 'skipped' }
            : {}),
        ...(selection.initialAssessment && !prePlanAssessment && !assessmentSkipped
          ? {
              initialAssessment: initialAssessmentPrescription(
                randomUUID(),
                window.startDate,
                constraints,
              ),
            }
          : {}),
      })
    }
    exportArtifact(request)
    const saved = await tx.planExchangeRequest.create({
      data: {
        id: request.requestId,
        userId,
        goalId: goal.id,
        draftId: draft.id,
        draftVersion: draft.version,
        schemaVersion: request.schemaVersion,
        generatedAt: now,
        snapshot: request,
      },
    })
    // Prisma/PostgreSQL JSON numeric serialization can normalize trailing precision.
    // Build both outputs from the stored representation used by subsequent imports.
    return exportArtifact(saved.snapshot)
  })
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
