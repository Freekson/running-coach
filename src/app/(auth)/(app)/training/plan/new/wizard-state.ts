import { z } from 'zod'
import { planConstraintsSchema } from '@/lib/plan-constraints'
import type { GoalRecord } from '@/lib/goals'
import type { PlanDraftResume } from '@/lib/plan-export'
import { EXCHANGE_LIMITS } from '@/schemas/plan-exchange.v1'
import { runningBackgroundSchema } from '@/lib/goal-feasibility'
import {
  exportFormStateSchema,
  normalizeExportFormState,
} from '../../../goals/[id]/export/plan-export-state'

export const wizardStateSchema = z.object({
  version: z.literal(1),
  goalId: z.string().max(36),
  purpose: z.enum(['GOAL', 'RUNNING_FITNESS']).optional(),
  planName: z.string().max(160).optional(),
  step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  setup: z
    .object({
      mode: z.enum(['initial', 'refresh']).optional(),
      runningBackground: runningBackgroundSchema.optional(),
      goalName: z.string().max(160),
      goalDate: z.string().nullable().optional(),
      draftId: z.uuid(),
      version: z.number().int().nonnegative(),
      constraints: planConstraintsSchema,
      measurementSystem: z.enum(['METRIC', 'IMPERIAL']),
      today: z.string(),
      completedPlanDay: z.string().optional(),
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
export const wizardDraftStorageKey = (ownerId: string, draftId: string, version: number) =>
  `running-coach:plan-wizard:v1:${ownerId}:draft:${draftId}:${version}`

export function readResumedWizard(
  storage: Pick<Storage, 'getItem'>,
  ownerId: string,
  resume: PlanDraftResume,
  planId?: string,
): WizardState {
  const exactKey = wizardDraftStorageKey(ownerId, resume.setup.draftId, resume.setup.version)
  for (const key of [
    exactKey,
    wizardStorageKey(ownerId, planId),
    ...(resume.goalId ? [wizardGoalStorageKey(ownerId, resume.goalId)] : []),
  ]) {
    let saved: WizardState
    try {
      saved = readWizard(storage, key)
    } catch (error) {
      if (key === exactKey) throw error
      continue
    }
    if (
      saved.goalId === (resume.goalId ?? '') &&
      saved.setup?.draftId === resume.setup.draftId &&
      saved.setup.version === resume.setup.version
    )
      return {
        ...reconcileWizardGoal(saved, {
          name: resume.setup.goalName,
        }),
        setup: resume.setup,
        purpose: resume.goalId ? 'GOAL' : 'RUNNING_FITNESS',
      }
  }
  return {
    ...emptyWizard,
    goalId: resume.goalId ?? '',
    purpose: resume.goalId ? 'GOAL' : 'RUNNING_FITNESS',
    setup: resume.setup,
  }
}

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
  goal: Pick<GoalRecord, 'name'> | undefined,
): WizardState {
  if (!state.setup || !goal) return state
  if (state.setup.goalName === goal.name) return state
  return { ...state, setup: { ...state.setup, goalName: goal.name } }
}
