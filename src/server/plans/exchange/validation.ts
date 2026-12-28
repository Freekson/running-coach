import 'server-only'

import { z } from 'zod'
import { estimateWorkout } from '@/lib/workout-estimate'
import type { ImportError, PlanImportResult } from '@/lib/plan-import'
import { planImportCommandSchema } from '@/lib/plan-import'
import type { ExchangeRequest, ExchangeResponse } from '@/schemas/plan-exchange.v1'
import { parsePlanResponseJson } from './package'
import { importError, invalidImport, schemaImportErrors } from './repair'
import { reviewTrainingLoad, type LoadWorkout } from './training-load'

export const IMPORT_WORK_LIMITS = {
  expandedStepsPerWorkout: 10000,
  expandedStepsTotal: 100000,
} as const

/** Explicit operations preserve omitted commitments. Do not use RUN-33 replacement semantics here. */
export function resolveResponseWorkouts(
  request: ExchangeRequest,
  response: ExchangeResponse,
): LoadWorkout[] {
  const schedule = new Map<string, LoadWorkout>()
  if (request.mode === 'refresh') {
    request.currentApprovedRevision.workouts.forEach((w, index) => {
      // Refresh replaces omitted future prescriptions. Keep only protected
      // commitments in the baseline; submitted operations add the replacement
      // schedule below.
      if (
        !w.cancelled &&
        !w.completedAt &&
        w.outcome !== 'missed' &&
        w.outcome !== 'completed' &&
        (w.lockedAt !== null || w.scheduledDate < request.athleteLocalDate)
      )
        schedule.set(w.workoutId, { ...w, path: ['currentApprovedRevision', 'workouts', index] })
    })
  }
  const entries = response.mode === 'initial' ? response.workouts : response.operations
  entries.forEach((w, index) => {
    if ('operation' in w && w.operation === 'cancel') schedule.delete(w.workoutId)
    else if ('scheduledDate' in w)
      schedule.set(w.workoutId, {
        ...w,
        path: [response.mode === 'initial' ? 'workouts' : 'operations', index],
      })
  })
  return [...schedule.values()]
    .filter(
      (w) =>
        w.scheduledDate >= response.detailWindow.startDate &&
        w.scheduledDate <= response.detailWindow.endDate,
    )
    .sort(
      (a, b) =>
        a.scheduledDate.localeCompare(b.scheduledDate) || a.workoutId.localeCompare(b.workoutId),
    )
}

/** Shared manual/BYOK pipeline. The caller must authorize and recheck live state. No persistence. */
export function validatePlanResponse(
  request: ExchangeRequest,
  text: string,
  review: Pick<
    z.infer<typeof planImportCommandSchema>,
    'acknowledgedWarningIds' | 'warningRationale'
  > = { acknowledgedWarningIds: [] },
): PlanImportResult {
  let response: ExchangeResponse
  try {
    response = parsePlanResponseJson(text, request)
  } catch (error) {
    if (error instanceof z.ZodError) return invalidImport(schemaImportErrors(error))
    throw error
  }
  const workouts = resolveResponseWorkouts(request, response)
  const errors: ImportError[] = []
  let importedExpandedSteps = 0
  for (const workout of workouts) {
    const estimate = estimateWorkout(workout.definition)
    // Only definitions submitted in this response are subject to new import
    // limits. Retained approved definitions cannot be repaired by the generator.
    if (workout.path[0] !== 'currentApprovedRevision') {
      importedExpandedSteps += estimate.stepCount
      if (estimate.stepCount > IMPORT_WORK_LIMITS.expandedStepsPerWorkout)
        errors.push(
          importError(
            'step_limit',
            [...workout.path, 'definition', 'steps'],
            `Expected at most ${IMPORT_WORK_LIMITS.expandedStepsPerWorkout} expanded steps per workout`,
          ),
        )
    }
  }
  if (importedExpandedSteps > IMPORT_WORK_LIMITS.expandedStepsTotal)
    errors.push(
      importError(
        'step_limit',
        [],
        `Expected at most ${IMPORT_WORK_LIMITS.expandedStepsTotal} expanded steps across created and updated workouts`,
      ),
    )
  if (errors.length) return invalidImport(errors)
  const load = reviewTrainingLoad(response, workouts)
  const acknowledged = new Set(review.acknowledgedWarningIds)
  const acknowledgedWarningIds = load.warnings
    .filter((w) => acknowledged.has(w.id))
    .map((w) => w.id)
  const unacknowledgedWarningIds = load.warnings
    .filter((w) => !acknowledged.has(w.id))
    .map((w) => w.id)
  return {
    valid: true,
    errors: [],
    repairPrompt: null,
    preview: {
      requestId: request.requestId,
      draftVersion: request.draft.version,
      baseRevisionId:
        request.mode === 'refresh' ? request.currentApprovedRevision.revisionId : null,
      response,
      ...load,
      review: {
        acknowledgedWarningIds,
        unacknowledgedWarningIds,
        warningRationale: review.warningRationale ?? null,
        readyForExplicitApproval: unacknowledgedWarningIds.length === 0,
        requiresExplicitApproval: true,
        approved: false,
        published: false,
      },
    },
  }
}
