import { z } from 'zod'
import { planConstraintsSchema } from '@/lib/plan-constraints'
import type { GoalRecord } from '@/lib/goals'
import { EXCHANGE_LIMITS } from '@/schemas/plan-exchange.v1'
import { runningBackgroundSchema } from '@/lib/goal-feasibility'
import {
  exportFormStateSchema,
  normalizeExportFormState,
} from '../../../goals/[id]/export/plan-export-state'

export const wizardStateSchema = z.object({
  version: z.literal(1),
  goalId: z.string().max(36),
  step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  setup: z
    .object({
      mode: z.enum(['initial', 'refresh']).optional(),
      runningBackground: runningBackgroundSchema.optional(),
      goalName: z.string().max(160),
      goalDate: z.string().nullable(),
      draftId: z.uuid(),
      version: z.number().int().nonnegative(),
      constraints: planConstraintsSchema,
      measurementSystem: z.enum(['METRIC', 'IMPERIAL']),
      today: z.string(),
    })
    .optional(),
  exportState: exportFormStateSchema.optional(),
  text: z.string().max(EXCHANGE_LIMITS.responseBytes),
})
export type WizardState = z.infer<typeof wizardStateSchema>
export const emptyWizard: WizardState = { version: 1, goalId: '', step: 1, text: '' }
export const wizardStorageKey = (ownerId: string, planId?: string) =>
  `running-coach:plan-wizard:v1:${ownerId}${planId ? `:refresh:${planId}` : ''}`
export const wizardGoalStorageKey = (ownerId: string, goalId: string) =>
  `running-coach:plan-wizard:v1:${ownerId}:goal:${goalId}`

export function readWizard(storage: Pick<Storage, 'getItem'>, key: string): WizardState {
  // An unreadable draft must not be treated as an absent draft and overwritten.
  const text = storage.getItem(key)
  if (text === null) return { ...emptyWizard }
  try {
    if (!text || text.length > 1_500_000) throw new Error('Unreadable draft')
    const result = wizardStateSchema.safeParse(JSON.parse(text))
    if (!result.success) throw new Error('Unreadable draft')
    const state = result.data
    if (state.exportState) state.exportState = normalizeExportFormState(state.exportState)
    // Stored work is recoverable input, never a trusted validation or approval result.
    if (!state.setup) state.step = 1
    else if (!state.exportState?.result && state.step === 3) state.step = 2
    return state
  } catch {
    throw new Error('Your saved draft needs recovery before it can be replaced.')
  }
}

export function reconcileWizardGoal(
  state: WizardState,
  goal: Pick<GoalRecord, 'name' | 'targetDate'> | undefined,
): WizardState {
  if (!state.setup || !goal) return state
  const dateChanged = state.setup.goalDate !== goal.targetDate
  if (!dateChanged && state.setup.goalName === goal.name) return state
  return {
    ...state,
    step: dateChanged ? 1 : state.step,
    setup: { ...state.setup, goalName: goal.name, goalDate: goal.targetDate },
    exportState:
      dateChanged && state.exportState
        ? { ...state.exportState, result: undefined, preparedRequest: undefined }
        : state.exportState,
  }
}
