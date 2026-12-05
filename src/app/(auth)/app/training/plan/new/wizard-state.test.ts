import { expect, it } from 'vitest'
import {
  readWizard,
  reconcileWizardGoal,
  wizardGoalStorageKey,
  wizardStorageKey,
  emptyWizard,
} from './wizard-state'
import { wizardSaved, wizardOwner, wizardGoal } from './plan-wizard.fixtures'

it('restores recoverable inputs without trusting stored approval or validation', () => {
  const saved = { ...wizardSaved, step: 3, approved: true, validation: { valid: true } }
  const result = readWizard({ getItem: () => JSON.stringify(saved) }, 'draft')
  expect(result).toEqual({ ...wizardSaved, step: 3 })
  expect(result).not.toHaveProperty('approved')
  expect(result).not.toHaveProperty('validation')
})
it('isolates storage keys by account and handles corrupt or unavailable storage', () => {
  expect(wizardStorageKey(wizardOwner)).not.toBe(wizardStorageKey('another-user'))
  expect(wizardGoalStorageKey(wizardOwner, 'goal')).not.toBe(
    wizardGoalStorageKey('another-user', 'goal'),
  )
  expect(wizardGoalStorageKey(wizardOwner, 'goal')).not.toBe(
    wizardGoalStorageKey(wizardOwner, 'other-goal'),
  )
  for (const text of [
    '{broken',
    '{}',
    JSON.stringify({
      ...wizardSaved,
      exportState: {
        ...wizardSaved.exportState,
        result: { ...wizardSaved.exportState?.result, json: '{}' },
      },
    }),
  ])
    expect(readWizard({ getItem: () => text }, 'draft')).toEqual(emptyWizard)
  expect(() =>
    readWizard(
      {
        getItem: () => {
          throw new Error('Blocked')
        },
      },
      'draft',
    ),
  ).toThrow('Blocked')
})

it.each(['2027-02-15', '2026-12-31', null])(
  'updates a restored goal date to %s without losing draft inputs or trusting the old request',
  (targetDate) => {
    const state = { ...wizardSaved, step: 3 as const }
    const restored = reconcileWizardGoal(state, { ...wizardGoal, targetDate })
    expect(restored.setup?.goalDate).toBe(targetDate)
    expect(restored.step).toBe(1)
    expect(restored.exportState?.result).toBeUndefined()
    expect(restored.text).toBe(state.text)
    expect(restored.exportState).toEqual({ ...state.exportState, result: undefined })
    expect(restored.setup?.constraints).toEqual(state.setup?.constraints)
    expect(state.exportState?.result).toBeDefined()
  },
)

it('preserves an unchanged goal request and does not reconcile an unavailable goal', () => {
  expect(reconcileWizardGoal(wizardSaved, wizardGoal)).toBe(wizardSaved)
  expect(reconcileWizardGoal(wizardSaved, undefined)).toBe(wizardSaved)
})
it('keeps invalid schedule edits and malformed response text so validation failures are recoverable', () => {
  const state = {
    ...wizardSaved,
    text: '{broken response',
    exportState: {
      ...wizardSaved.exportState,
      constraints: { ...wizardSaved.setup!.constraints, sessionsPerWeek: 7, availableWeekdays: [] },
    },
  }
  const restored = readWizard({ getItem: () => JSON.stringify(state) }, 'draft')
  expect(restored.text).toBe('{broken response')
  expect(restored.exportState?.constraints?.availableWeekdays).toEqual([])
})

it.each([false, true])(
  'updates legacy unknown background and invalidates a consented old request: %s',
  (shared) => {
    const saved = {
      ...wizardSaved,
      step: 3,
      exportState: {
        ...wizardSaved.exportState!,
        background: { experience: 'unknown', firstWorkoutEver: null },
        consent: { ...wizardSaved.exportState!.consent, athleteReport: shared },
      },
    }
    const restored = readWizard({ getItem: () => JSON.stringify(saved) }, 'draft')
    expect(restored.step).toBe(1)
    expect(restored.exportState?.background).toEqual({
      experience: 'new_runner',
      firstWorkoutEver: null,
    })
    expect(restored.exportState?.result).toEqual(
      shared ? undefined : wizardSaved.exportState!.result,
    )
    expect(restored.text).toBe(wizardSaved.text)
  },
)
