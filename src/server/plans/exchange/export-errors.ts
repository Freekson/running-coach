import 'server-only'
import { z } from 'zod'

const messages = {
  assessment_not_indicated:
    'Recent running history is adequate. Prepare the ordinary plan without an Initial Assessment.',
  assessment_already_planned:
    'An Initial Assessment is already scheduled in an active plan. Review that plan, or uncheck Initial Assessment to continue with a conservative plan.',
  assessment_separate: 'Complete the easy assessment separately before creating your plan.',
  background_changed:
    'Your running background changed in another session. Reload the page to use the latest information, then prepare the request again.',
  start_date:
    'The workout start date is in the past in your plan timezone. Return to Goal & Schedule and choose today or a later date.',
  refresh_start_date:
    'An update can change future workouts only. Return to Goal & Schedule and choose tomorrow or a later start date.',
  window_length: 'Choose a workout window of 14–28 days in Goal & Schedule.',
  strategy_start:
    'The workout window starts before your overall training schedule. Return to Goal & Schedule and check both start dates.',
  goal_date:
    'The workout window ends after your confirmed Plan event date. Choose an earlier start, a shorter window, or revise the event constraint in Goal & Schedule.',
  future_result:
    'A race or test result is dated in the future. Correct or remove it before preparing the prompt.',
  size: 'The request is too large. Reduce optional data or notes, or remove some saved workout feedback, then try again. Your plan is unchanged.',
} as const

export class PlanExportValidationError extends Error {
  constructor(public readonly code: keyof typeof messages) {
    super(messages[code])
  }
}

/** Classify known validation failures without returning raw Zod messages or values. */
export function exportValidationMessage(error: z.ZodError): string {
  if (
    error.issues.some((issue) =>
      ['Request package exceeds byte limit', 'Copy prompt exceeds byte limit'].includes(
        issue.message,
      ),
    )
  )
    return messages.size
  const path = error.issues[0]?.path ?? []
  if (
    error.issues.some(
      (issue) =>
        issue.code === 'too_big' &&
        issue.path[0] === 'trainingContext' &&
        issue.path[1] === 'planCalibration' &&
        issue.path[2] === 'feedback',
    )
  )
    return messages.size
  if (path[0] === 'allowedDetailWindow')
    return 'The workout dates are invalid. Return to Goal & Schedule and choose a 14–28 day window, starting today or later for a new plan.'
  if (path[0] === 'background')
    return 'Check the optional running-background fields. Notes must be at most 1,000 characters and race/test results must have valid dates, distances and times.'
  if (
    path[0] === 'constraints' ||
    path[0] === 'timezone' ||
    (path[0] === 'draft' && path[1] === 'constraints')
  )
    return 'Check your training schedule: choose 1–7 sessions per week, enough available weekdays and a valid session duration.'
  if (path[0] === 'trainingContext')
    return 'Saved training data could not be validated for export. Your goal and schedule have not changed. Try preparing the request again; if this persists, report this training-data error.'
  if (path[0] === 'goal')
    return 'The saved goal could not be validated for export. Review the goal fields before preparing another request.'
  return 'The export settings could not be validated. Reload this page and prepare the request again. Your saved goal is preserved.'
}
