import packet from '@/../docs/fixtures/plan-exchange-v2/initial.package.json'
import responseJson from '@/../docs/fixtures/plan-exchange-v2/initial.response.json'
import type { GoalRecord } from '@/lib/goals'
import { planConstraintsSchema } from '@/lib/plan-constraints'
import { defaultExportConsent, type ExportSetup } from '@/lib/plan-export'
import type { PlanImportResult } from '@/lib/plan-import'
import { estimateWorkout } from '@/lib/workout-estimate'
import { exchangeRequestV2Schema, exchangeResponseSchema } from '@/schemas/plan-exchange.v1'
import type { WizardState } from './wizard-state'

const request = exchangeRequestV2Schema.parse(packet.request)
const response = exchangeResponseSchema.parse(responseJson)
export const wizardOwner = '00000000-0000-4000-8000-000000000900'
export const wizardGoal: GoalRecord = {
  ...request.goal,
  durationWeeks: null,
  id: '00000000-0000-4000-8000-000000000102',
  archived: false,
}
export const wizardSetup: ExportSetup = {
  goalName: wizardGoal.name,
  goalDate: null,
  draftId: request.draft.draftId,
  version: 0,
  constraints: planConstraintsSchema.parse(packet.request.draft.constraints),
  measurementSystem: 'METRIC',
  today: '2026-11-15',
}
export const wizardArtifact = {
  requestId: request.requestId,
  sourceRevision: 'a'.repeat(64),
  json: JSON.stringify({
    ...packet,
    request: {
      ...packet.request,
      consent: { ...packet.request.consent, assessmentFeedback: true },
    },
  }),
  prompt: `Follow this request package and return JSON: ${JSON.stringify({ ...packet, request: { ...packet.request, consent: { ...packet.request.consent, assessmentFeedback: true } } })}`,
  bytes: JSON.stringify(packet).length,
}
export const wizardSaved: WizardState = {
  version: 1,
  goalId: wizardGoal.id,
  step: 2,
  setup: wizardSetup,
  text: JSON.stringify(response),
  exportState: {
    constraints: wizardSetup.constraints,
    consent: defaultExportConsent,
    background: { experience: 'new_runner', firstWorkoutEver: null },
    start: request.allowedDetailWindow.startDate,
    length: '28',
    result: wizardArtifact,
    race: { date: '', distance: '', seconds: '', kind: 'race' },
  },
}
export const wizardPreview: Extract<PlanImportResult, { valid: true }> = {
  valid: true,
  errors: [],
  repairPrompt: null,
  preview: {
    requestId: request.requestId,
    draftVersion: 0,
    baseRevisionId: null,
    response,
    methodVersion: 'recorded-load-v1',
    weeks: [],
    sessions:
      response.mode === 'initial'
        ? response.workouts.map((w, i) => ({
            workoutId: w.workoutId,
            scheduledDate: w.scheduledDate,
            path: ['workouts', i],
            estimate: estimateWorkout(w.definition),
            intervalSeconds: 0,
            intervalMeters: 0,
          }))
        : [],
    warnings: [
      {
        id: 'abcdef012345abcdef012345',
        severity: 'warning',
        code: 'duration_unknown',
        confidence: 'low',
        path: [],
        workoutIds: [],
        message: 'The selected session duration cannot be determined.',
        evidence: { proposed: 0, observed: 3600, unit: 's', window: response.detailWindow },
      },
    ],
    review: {
      acknowledgedWarningIds: [],
      unacknowledgedWarningIds: ['abcdef012345abcdef012345'],
      warningRationale: null,
      readyForExplicitApproval: false,
      requiresExplicitApproval: true,
      approved: false,
      published: false,
    },
  },
}
