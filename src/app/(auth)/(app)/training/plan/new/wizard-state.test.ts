import { expect, it } from 'vitest'
import {
  readWizard,
  readResumedWizard,
  reconcileWizardGoal,
  wizardGoalStorageKey,
  wizardStorageKey,
  wizardDraftStorageKey,
} from './wizard-state'
import { wizardSaved, wizardOwner, wizardGoal } from './plan-wizard.fixtures'
import { normalizeExportFormState } from '../../../goals/[id]/export/plan-export-state'
import legacyPacket from '@/../docs/fixtures/plan-exchange-v1/initial.package.json'

it('restores recoverable inputs without trusting stored approval or validation', () => {
  const saved = { ...wizardSaved, step: 3, approved: true, validation: { valid: true } }
  const result = readWizard({ getItem: () => JSON.stringify(saved) }, 'draft')
  expect(result).toEqual({ ...wizardSaved, step: 3 })
  expect(result).not.toHaveProperty('approved')
  expect(result).not.toHaveProperty('validation')
})
it('reissues a legacy v1 draft without converting dates or losing response text', () => {
  const saved = {
    ...wizardSaved,
    step: 3,
    setup: { ...wizardSaved.setup!, goalDate: '2027-01-31' },
    exportState: {
      ...wizardSaved.exportState!,
      result: { ...wizardSaved.exportState!.result!, json: JSON.stringify(legacyPacket) },
    },
  }
  const result = readWizard({ getItem: () => JSON.stringify(saved) }, 'legacy')
  expect(result.step).toBe(2)
  expect(result.exportState?.result).toBeUndefined()
  expect(result.exportState?.preparedRequest).toBeUndefined()
  expect(result.setup?.constraints.eventDate).toBeUndefined()
  expect(result.text).toBe(saved.text)
  expect(result.exportState?.constraints).toEqual(saved.exportState.constraints)
})

it('invalidates an old goal request when resuming an exact server draft after the goal date changes', () => {
  const setup = { ...wizardSaved.setup!, goalDate: '2090-04-01' }
  const exactKey = wizardDraftStorageKey(wizardOwner, setup.draftId, setup.version)
  const storage = {
    getItem: (key: string) => (key === exactKey ? JSON.stringify(wizardSaved) : null),
  }
  const restored = readResumedWizard(storage, wizardOwner, { goalId: wizardGoal.id, setup })
  expect(restored.setup).toEqual(setup)
  expect(restored.step).toBe(wizardSaved.step)
  expect(restored.exportState?.result).toEqual(wizardSaved.exportState?.result)
  expect(restored.exportState?.preparedRequest).toBeUndefined()
  expect(restored.text).toBe(wizardSaved.text)
})

it('restores the fitness purpose from the selected server draft even if browser data lacks it', () => {
  const setup = wizardSaved.setup!
  const exactKey = wizardDraftStorageKey(wizardOwner, setup.draftId, setup.version)
  const saved = { ...wizardSaved, goalId: '', purpose: undefined }
  const storage = { getItem: (key: string) => (key === exactKey ? JSON.stringify(saved) : null) }
  const restored = readResumedWizard(storage, wizardOwner, { goalId: null, setup })
  expect(restored.purpose).toBe('RUNNING_FITNESS')
  expect(restored.text).toBe(saved.text)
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
  expect(restored.consent.athleteReport).toBe(true)
  expect(restored.consent.limitationsOrFatigue).toBe(false)
})
it('reissues old core-excluded drafts while preserving optional recovery, schedule and response', () => {
  const saved = structuredClone(wizardSaved)
  saved.step = 3
  const exported = saved.exportState!
  exported.consent = {
    ...exported.consent,
    recordedActivityMetrics: false,
    activityHeartRate: false,
    recordedLaps: false,
    athleteReport: false,
    recovery: true,
  }
  exported.preparedRequest = { consent: exported.consent, artifact: exported.result! }
  const restored = readWizard({ getItem: () => JSON.stringify(saved) }, 'draft')
  expect(restored.step).toBe(2)
  expect(restored.exportState?.consent).toEqual({
    ...wizardSaved.exportState!.consent,
    recovery: true,
  })
  expect(restored.exportState?.result).toBeUndefined()
  expect(restored.exportState?.preparedRequest).toBeUndefined()
  expect(restored.text).toBe(saved.text)
  expect(restored.setup).toEqual(saved.setup)
  expect(normalizeExportFormState(restored.exportState!)).toEqual(restored.exportState)
})
it('does not reuse cached core-excluded JSON even when the control metadata already includes core data', () => {
  const saved = structuredClone(wizardSaved)
  saved.step = 3
  const exported = saved.exportState!
  const packet = JSON.parse(exported.result!.json)
  packet.request.consent.athleteReport = false
  delete packet.request.trainingContext.athleteReport
  exported.result!.json = JSON.stringify(packet)
  exported.preparedRequest = { consent: exported.consent, artifact: exported.result! }
  const restored = readWizard({ getItem: () => JSON.stringify(saved) }, 'draft')
  expect(restored.exportState?.result).toBeUndefined()
  expect(restored.exportState?.preparedRequest).toBeUndefined()
  expect(restored.text).toBe(saved.text)
  expect(restored.step).toBe(2)
})
it('reissues a cached request that omitted feedback while preserving the response', () => {
  const saved = structuredClone(wizardSaved)
  saved.step = 3
  const exported = saved.exportState!
  const packet = JSON.parse(exported.result!.json)
  packet.request.consent.assessmentFeedback = false
  exported.consent.assessmentFeedback = false
  exported.result!.json = JSON.stringify(packet)
  exported.preparedRequest = { consent: exported.consent, artifact: exported.result! }
  const restored = readWizard({ getItem: () => JSON.stringify(saved) }, 'draft')
  expect(restored.exportState?.result).toBeUndefined()
  expect(restored.exportState?.preparedRequest).toBeUndefined()
  expect(restored.exportState?.consent.assessmentFeedback).toBe(true)
  expect(restored.text).toBe(saved.text)
  expect(restored.step).toBe(2)
})
it('keeps an issued fitness request that already includes workout feedback', () => {
  const saved = structuredClone(wizardSaved)
  saved.goalId = ''
  saved.purpose = 'RUNNING_FITNESS'
  const artifact = saved.exportState!.result!
  const packet = JSON.parse(artifact.json)
  packet.request.schemaVersion = 3
  packet.request.purpose = 'RUNNING_FITNESS'
  packet.request.goal = null
  artifact.json = JSON.stringify(packet)
  const restored = readWizard({ getItem: () => JSON.stringify(saved) }, 'fitness')
  expect(restored.exportState?.consent.assessmentFeedback).toBe(true)
  expect(restored.exportState?.result?.requestId).toBe(artifact.requestId)
  expect(restored.text).toBe(saved.text)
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
    expect(() => readWizard({ getItem: () => text }, 'draft')).toThrow('needs recovery')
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
    const goal = { ...wizardGoal, legacyTargetDate: targetDate }
    const restored = reconcileWizardGoal(state, goal)
    expect(restored.setup?.goalDate).toBe(state.setup?.goalDate)
    expect(restored.step).toBe(state.step)
    expect(restored.exportState?.result).toEqual(state.exportState?.result)
    expect(restored.text).toBe(state.text)
    expect(restored.exportState).toEqual({
      ...state.exportState,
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
  'preserves unknown background and reissues only the excluded request: %s',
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
    expect(restored.step).toBe(shared ? 3 : 2)
    expect(restored.exportState?.background).toEqual({
      experience: 'unknown',
      firstWorkoutEver: null,
    })
    expect(restored.exportState?.result).toEqual(
      shared ? wizardSaved.exportState!.result : undefined,
    )
    expect(restored.exportState?.consent.athleteReport).toBe(true)
    expect(restored.text).toBe(wizardSaved.text)
  },
)
