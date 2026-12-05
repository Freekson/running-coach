import { expect, it } from 'vitest'
import {
  readWizard,
  reconcileWizardGoal,
  wizardGoalStorageKey,
  wizardStorageKey,
  emptyWizard,
} from './wizard-state'
import { wizardSaved, wizardOwner, wizardGoal } from './plan-wizard.fixtures'
import { normalizeExportFormState } from '../../../goals/[id]/export/plan-export-state'

it('restores recoverable inputs without trusting stored approval or validation', () => {
  const saved = { ...wizardSaved, step: 3, approved: true, validation: { valid: true } }
  const result = readWizard({ getItem: () => JSON.stringify(saved) }, 'draft')
  expect(result).toEqual({ ...wizardSaved, step: 3 })
  expect(result).not.toHaveProperty('approved')
  expect(result).not.toHaveProperty('validation')
})

it('reissues retired manual-context requests without losing schedule, consent, notes or response', () => {
  const state = {
    ...wizardSaved,
    exportState: {
      ...wizardSaved.exportState!,
      background: {
        experience: 'unknown' as const,
        firstWorkoutEver: null,
        easyEffort: 'Manually entered pace',
        limitationsOrFatigue: 'Saved private note',
      },
      race: { date: '2026-01-01', distance: '5000', seconds: '1500', kind: 'race' as const },
      preparedRequest: {
        consent: wizardSaved.exportState!.consent,
        artifact: wizardSaved.exportState!.result!,
      },
    },
  }
  const restored = readWizard({ getItem: () => JSON.stringify(state) }, 'draft')
  expect(restored.exportState?.result).toBeUndefined()
  expect(restored.exportState?.preparedRequest).toBeUndefined()
  expect(restored.exportState?.background).toEqual({
    experience: 'unknown',
    firstWorkoutEver: null,
    limitationsOrFatigue: 'Saved private note',
  })
  expect(restored.exportState?.race.date).toBe('')
  expect(restored.exportState?.consent).toEqual(state.exportState.consent)
  expect(restored.setup?.constraints).toEqual(state.setup!.constraints)
  expect(restored.text).toBe(state.text)
  expect(normalizeExportFormState(restored.exportState!)).toEqual(restored.exportState)
})

it('does not reactivate a hidden sensitive choice when restoring an excluded background', () => {
  const restored = normalizeExportFormState({
    ...wizardSaved.exportState!,
    consent: {
      ...wizardSaved.exportState!.consent,
      athleteReport: false,
      limitationsOrFatigue: true,
    },
  })
  expect(restored.consent.athleteReport).toBe(false)
  expect(restored.consent.limitationsOrFatigue).toBe(false)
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
    JSON.stringify({
      ...wizardSaved,
      exportState: {
        ...wizardSaved.exportState,
        result: undefined,
        preparedRequest: {
          consent: wizardSaved.exportState!.consent,
          artifact: { ...wizardSaved.exportState!.result, json: '{}' },
        },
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
    const state = {
      ...wizardSaved,
      step: 3 as const,
      exportState: {
        ...wizardSaved.exportState!,
        preparedRequest: {
          consent: wizardSaved.exportState!.consent,
          artifact: wizardSaved.exportState!.result!,
        },
      },
    }
    const restored = reconcileWizardGoal(state, { ...wizardGoal, targetDate })
    expect(restored.setup?.goalDate).toBe(targetDate)
    expect(restored.step).toBe(1)
    expect(restored.exportState?.result).toBeUndefined()
    expect(restored.text).toBe(state.text)
    expect(restored.exportState).toEqual({
      ...state.exportState,
      result: undefined,
      preparedRequest: undefined,
    })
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
  'preserves unknown background and recoverable request without inventing novice status: %s',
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
    expect(restored.step).toBe(3)
    expect(restored.exportState?.background).toEqual({
      experience: 'unknown',
      firstWorkoutEver: null,
    })
    expect(restored.exportState?.result).toEqual(wizardSaved.exportState!.result)
    expect(restored.text).toBe(wizardSaved.text)
  },
)
