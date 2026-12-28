import 'server-only'
import { skippedWorkoutIds } from '@/lib/plan-snapshot'

import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { healthLocalDay } from '@/lib/health-history'
import { planImportCommandSchema, type ImportError, type PlanImportResult } from '@/lib/plan-import'
import { exchangeRequestSchema } from '@/schemas/plan-exchange.v1'
import {
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { constraintsFromDraft, exchangeConstraintsFromDraft, PlanValidationError } from '../content'
import {
  planTransaction,
  requireDraft,
  PlanConflictError,
  PlanStateError,
  type PlanConflictReason,
} from '../transaction'
import { assertExchangeCurrent } from './package'
import {
  currentExchangeGoal,
  exchangeCompletionsAreCurrent,
  exchangeGoalIsCurrent,
  latestInitialAssessment,
} from './current'
import { importError, invalidImport, schemaImportErrors } from './repair'
import { validatePlanResponse } from './validation'
import { buildImportProposal } from './proposal'
import {
  assertGoalFeasible,
  assessRunningFitness,
  assertFeasibleProgression,
  GoalFeasibilityError,
} from '@/server/goals/feasibility'
import { readApprovedMacroStrategy } from './refresh-context'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import {
  validateInitialAssessment,
  assertConservativeCalibration,
  AssessmentValidationError,
} from '../assessment/policy'
import { calibrationMustStayConservative, planCalibrationForExport } from '../assessment/service'
import {
  projectPrePlanObservation,
  readPrePlanActivity,
  usablePrePlanObservation,
} from '../assessment/preplan-observation'
import {
  AssessmentPendingError,
  assertAssessmentResolved,
  assertRequiredAssessment,
} from '../assessment/skipped-publication'

function exchangeConflict(reason: PlanConflictReason): never {
  throw new PlanConflictError(undefined, reason)
}

/** One serializable read view. Validation never writes drafts, revisions, outboxes or provider state. */
export async function previewPlanImport(
  owner: OwnerContext,
  command: unknown,
  text: string,
  transaction?: Prisma.TransactionClient,
): Promise<PlanImportResult> {
  ownerId(owner)
  const parsed = planImportCommandSchema.safeParse(command)
  if (!parsed.success) return invalidImport(schemaImportErrors(parsed.error), false)
  const input = parsed.data
  try {
    const inspect = async (tx: Prisma.TransactionClient): Promise<PlanImportResult> => {
      const issued = await tx.planExchangeRequest.findFirst({
        where: ownedWhere(owner, {
          id: input.requestId,
          draftId: input.draftId,
          goalId: input.goalId,
        }),
      })
      if (!issued) throw new OwnedResourceNotFoundError()
      const latest = await tx.planExchangeRequest.findFirst({
        where: ownedWhere(owner, { draftId: input.draftId }),
        orderBy: { issuanceSequence: 'desc' },
        select: { id: true },
      })
      if (latest?.id !== issued.id) exchangeConflict('request')
      const request = exchangeRequestSchema.parse(issued.snapshot)
      if (
        request.mode === 'refresh' &&
        request.currentApprovedRevision.narrativePolicy !== 'withheld'
      )
        exchangeConflict('revision')
      const draft = await requireDraft(tx, owner, input.draftId)
      if (draft.goalId !== input.goalId || draft.state === 'APPROVED') exchangeConflict('draft')
      if (!draft.baseRevisionId) await assertAssessmentResolved(tx, owner, draft.goalId)
      const goal = input.goalId
        ? await tx.goal.findFirst({
            where: ownedWhere(owner, { id: input.goalId, archived: false }),
          })
        : null
      if (input.goalId && !goal) throw new OwnedResourceNotFoundError()
      if (!goal && request.schemaVersion !== 3) exchangeConflict('schema')
      const options = {
        constraints: {
          ...constraintsFromDraft(draft),
          ...(!draft.planId ? { startDate: request.allowedDetailWindow.startDate } : {}),
        },
        timezone: draft.timezone,
        draftId: draft.id,
        fallbackBackground: request.trainingContext.athleteReport?.experience,
      }
      const feasibility = goal
        ? await assertGoalFeasible(owner, currentExchangeGoal(goal), tx, {
            ...options,
            goalId: goal.id,
          })
        : await assessRunningFitness(owner, tx, options)
      if (!draft.baseRevisionId)
        await assertRequiredAssessment(
          tx,
          owner,
          input.goalId,
          feasibility.assessment.assessmentRecommendation,
          draft.id,
        )
      if (request.mode === 'initial') {
        const issuedAssessment = request.trainingContext.prePlanAssessment
        const latestAssessment = await latestInitialAssessment(tx, owner, input.goalId, draft.id)
        const currentAssessment = latestAssessment?.status === 'SKIPPED' ? null : latestAssessment
        const currentActivity = currentAssessment
          ? await readPrePlanActivity(tx, owner, currentAssessment.activityId)
          : null
        const currentFeedback =
          request.consent.assessmentFeedback && currentAssessment && currentActivity
            ? {
                effort: currentAssessment.effort,
                discomfort: currentAssessment.discomfort,
                stoppedEarly: currentAssessment.stoppedEarly,
              }
            : undefined
        const currentObservation = projectPrePlanObservation(
          usablePrePlanObservation(currentActivity),
          request.consent,
        )
        if (
          !!issuedAssessment !== !!currentAssessment ||
          JSON.stringify(issuedAssessment?.observation) !== JSON.stringify(currentObservation) ||
          (issuedAssessment?.observation &&
            issuedAssessment.observation.activityId !== currentAssessment?.activityId) ||
          JSON.stringify(issuedAssessment?.feedback) !== JSON.stringify(currentFeedback) ||
          (issuedAssessment?.continuousRunning ?? undefined) !==
            (request.consent.athleteReport
              ? (currentAssessment?.continuousRunning ?? undefined)
              : undefined)
        )
          exchangeConflict('assessment')
      }
      const plan = draft.planId
        ? await tx.trainingPlan.findFirst({
            where: ownedWhere(owner, { id: draft.planId, goalId: input.goalId }),
          })
        : null
      if (draft.planId && !plan) throw new OwnedResourceNotFoundError()
      const base = plan?.currentRevisionId
        ? await tx.planRevision.findFirst({
            where: ownedWhere(owner, {
              id: plan.currentRevisionId,
              planId: plan.id,
              goalId: input.goalId,
            }),
          })
        : null
      if (draft.baseRevisionId !== (base?.id ?? null) || (plan?.currentRevisionId && !base))
        exchangeConflict('revision')
      if (base)
        readApprovedMacroStrategy(
          z.object({ macroPlan: z.unknown() }).parse(base.snapshot).macroPlan,
          null,
        )
      if (goal && !exchangeGoalIsCurrent(request, goal)) exchangeConflict('goal')
      if (
        JSON.stringify(exchangeConstraintsFromDraft(draft)) !==
        JSON.stringify(request.draft.constraints)
      )
        exchangeConflict('constraints')
      try {
        assertExchangeCurrent(request, {
          requestId: latest.id,
          draftId: draft.id,
          draftVersion: draft.version,
          revisionId: base?.id ?? null,
          revisionNumber: base?.revisionNumber ?? null,
        })
      } catch (error) {
        if (error instanceof z.ZodError) {
          const path = error.issues[0]?.path[0]
          exchangeConflict(
            path === 'requestId'
              ? 'request'
              : path === 'draft' || path === 'draftId' || path === 'version'
                ? 'draft'
                : 'revision',
          )
        }
        throw error
      }
      if (
        issued.schemaVersion !== request.schemaVersion ||
        issued.draftVersion !== request.draft.version ||
        request.requestId !== issued.id
      )
        exchangeConflict('request')
      const now = new Date()
      const today = healthLocalDay(now.toISOString(), request.timezone)
      if (request.allowedDetailWindow.startDate < today) exchangeConflict('window')
      const savedRows = base
        ? await tx.planRevisionWorkout.findMany({
            where: ownedWhere(owner, { revisionId: base.id, planId: base.planId }),
            include: { workout: true },
          })
        : []
      const skipped = base ? new Set(skippedWorkoutIds(base.snapshot)) : new Set<string>()
      const rows = savedRows
        .filter((row) => !row.workout.removedByPause)
        .map((row) => ({
          ...row,
          ...(skipped.has(row.workoutId) ? { skipped: true } : {}),
        }))
      const prior = new Map(rows.map((w) => [w.workoutId, w]))
      // Completion affects retained sessions as well as explicit operations.
      // Reject stale evidence before building workload warnings or accepting
      // acknowledgements, even when the response omits the completed workout.
      if (!exchangeCompletionsAreCurrent(request, rows)) exchangeConflict('completion')
      const result = validatePlanResponse(request, text, input)
      if (!result.valid) return result
      const response = result.preview.response
      if (request.mode === 'initial' && request.initialAssessment && response.mode === 'initial')
        validateInitialAssessment(
          request.initialAssessment,
          response.workouts.map((workout) => ({ ...workout, cancelled: false })),
        )
      const errors: ImportError[] = []
      const entries = response.mode === 'initial' ? response.workouts : response.operations
      const key = response.mode === 'initial' ? 'workouts' : 'operations'
      const lockedDates = new Set(
        rows
          .filter((w) => w.workout.completedAt || w.workout.lockedAt)
          .map((w) => w.scheduledDate.toISOString().slice(0, 10)),
      )
      for (const [index, entry] of entries.entries()) {
        const old = prior.get(entry.workoutId)
        if (
          old &&
          (old.workout.completedAt ||
            old.workout.lockedAt ||
            old.scheduledDate.toISOString().slice(0, 10) <
              healthLocalDay(now.toISOString(), old.timezone))
        )
          errors.push(
            importError(
              'locked_workout',
              [key, index, 'workoutId'],
              'Preserve past, completed and locked workouts; export a fresh request',
              'This workout is no longer editable',
            ),
          )
        if (
          'scheduledDate' in entry &&
          (entry.scheduledDate <
            healthLocalDay(now.toISOString(), old?.timezone ?? request.timezone) ||
            lockedDates.has(entry.scheduledDate))
        )
          errors.push(
            importError(
              'invalid_date',
              [key, index, 'scheduledDate'],
              'Use an unlocked future local date from a fresh request',
            ),
          )
      }
      const newIds = entries
        .filter((w) => !('operation' in w) || w.operation === 'create')
        .map((w) => w.workoutId)
      if (newIds.length && (await tx.plannedWorkout.count({ where: { id: { in: newIds } } })))
        errors.push(
          importError(
            'workout_identity',
            [key],
            'Use new workout identities belonging to this request only',
          ),
        )
      if (errors.length) return invalidImport(errors, false)
      const proposal = buildImportProposal(
        rows,
        response,
        request.draft.constraints,
        now,
        base ? z.object({ macroPlan: z.unknown() }).parse(base.snapshot).macroPlan : undefined,
        null,
      )
      if (base) {
        const current = await planCalibrationForExport(tx, owner, base.planId, request.consent, now)
        const issuedCalibration = request.trainingContext.planCalibration
        if (current?.evidenceKey !== issuedCalibration?.evidenceKey) {
          // Older issued requests used an activity-only key. Preserve them only
          // when their complete consent-filtered evidence is still identical.
          const comparable = (value: NonNullable<typeof current>) => ({
            ...value,
            evidenceKey: '',
            ...(value.feedback
              ? {
                  feedback: [...value.feedback].sort(
                    (a, b) =>
                      a.activityId.localeCompare(b.activityId) ||
                      a.workoutId.localeCompare(b.workoutId),
                  ),
                }
              : {}),
          })
          if (
            !current ||
            !issuedCalibration ||
            JSON.stringify(comparable(current)) !== JSON.stringify(comparable(issuedCalibration))
          )
            exchangeConflict('calibration')
        }
        assertConservativeCalibration(
          savedRows.map((row) => ({
            workoutId: row.workoutId,
            scheduledDate: row.scheduledDate.toISOString().slice(0, 10),
            cancelled: row.cancelled,
            definition: workoutDefinitionSchema.parse(row.definition),
          })),
          proposal.workouts,
          response.detailWindow,
          await calibrationMustStayConservative(tx, owner, base.planId, now),
        )
      }
      assertFeasibleProgression(feasibility, proposal.workouts, {
        includeToday: proposal.allowNewToday,
      })
      if (response.mode === 'refresh') result.preview.refresh = proposal.refresh
      return result
    }
    return await (transaction ? inspect(transaction) : planTransaction(inspect))
  } catch (error) {
    if (error instanceof AssessmentPendingError)
      return invalidImport([importError('assessment_pending', [], error.message)], false)
    if (error instanceof AssessmentValidationError)
      return invalidImport(
        [importError('assessment_progression', ['workouts'], error.message)],
        true,
      )
    if (error instanceof GoalFeasibilityError) {
      const progression = error.assessment.reasons.includes('beginner_plan_load')
      return invalidImport(
        [
          importError(
            progression ? 'plan_progression' : 'goal_feasibility',
            progression ? ['workouts'] : ['goal'],
            error.message +
              (progression
                ? input.goalId
                  ? ' Reduce the proposed workload; keep the same goal and issued request.'
                  : ' Reduce the proposed workload and keep the same issued request.'
                : input.goalId
                  ? ' Edit the goal before creating or updating a plan.'
                  : ' Review your training schedule before creating or updating a plan.'),
          ),
        ],
        progression,
      )
    }
    if (error instanceof OwnedResourceNotFoundError)
      return invalidImport(
        [
          importError(
            'request_unavailable',
            ['requestId'],
            'Select an issued request for your own plan and draft',
          ),
        ],
        false,
      )
    if (error instanceof PlanConflictError || error instanceof PlanStateError) {
      const reason = error instanceof PlanConflictError ? error.reason : 'draft'
      const conflict =
        reason === 'request'
          ? {
              path: ['requestId'],
              expected:
                'This response belongs to a different request than the one currently open. Export a new request from the current plan.',
            }
          : reason === 'schema'
            ? {
                path: ['schemaVersion'],
                expected:
                  'This request uses an outdated plan format. Return to the plan setup and export a new request.',
              }
            : reason === 'draft'
              ? {
                  path: ['draft'],
                  expected:
                    'The plan setup changed after this response was exported. Return to the plan setup and export a new request.',
                }
              : reason === 'revision'
                ? {
                    path: ['currentApprovedRevision'],
                    expected:
                      'The approved plan changed after this response was exported. Export a new request from the current plan.',
                  }
                : reason === 'goal'
                  ? {
                      path: ['goal'],
                      expected:
                        'The goal data used for this request no longer matches the current goal. Export a new request from the current plan.',
                    }
                  : reason === 'constraints'
                    ? {
                        path: ['draft', 'constraints'],
                        expected:
                          'This response was generated for an older training schedule. Export a new request after saving the current schedule.',
                      }
                    : reason === 'assessment'
                      ? {
                          path: ['trainingContext', 'prePlanAssessment'],
                          expected:
                            'The assessment changed after this response was exported. Review the assessment and export a new request.',
                        }
                      : reason === 'completion'
                        ? {
                            path: ['currentApprovedRevision', 'workouts'],
                            expected:
                              'A workout completion changed after this response was exported. Export a new request so completed training is preserved.',
                          }
                        : reason === 'window'
                          ? {
                              path: ['allowedDetailWindow'],
                              expected:
                                'The start date in your ChatGPT request has already passed. Generate a new prompt with current dates.',
                            }
                          : reason === 'calibration'
                            ? {
                                path: ['trainingContext', 'planCalibration'],
                                expected:
                                  'The plan calibration data changed after this response was exported. Export a new request from the current plan.',
                              }
                            : {
                                path: ['plan'],
                                expected:
                                  'The plan changed while this response was being checked. Export a new request from the current plan.',
                              }
      return invalidImport([importError('stale_request', conflict.path, conflict.expected)], false)
    }
    if (error instanceof PlanValidationError)
      return invalidImport(
        [
          importError(
            'revision_conflict',
            [],
            'Preserve completed and locked history and export a fresh request',
          ),
        ],
        false,
      )
    if (error instanceof z.ZodError)
      return invalidImport(
        [
          importError(
            'snapshot_unavailable',
            ['requestId'],
            'Export a fresh supported request snapshot',
          ),
        ],
        false,
      )
    throw error
  }
}
