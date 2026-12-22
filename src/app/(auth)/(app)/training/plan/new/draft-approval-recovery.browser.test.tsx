// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { DraftApprovalRecovery } from './draft-approval-recovery'
import {
  wizardArtifact,
  wizardGoal,
  wizardOwner,
  wizardSaved,
  wizardSetup,
} from './plan-wizard.fixtures'
import { wizardDraftStorageKey, wizardGoalStorageKey, wizardStorageKey } from './wizard-state'

const mocks = vi.hoisted(() => ({ recover: vi.fn(), notify: vi.fn(), replace: vi.fn() }))
vi.mock('./actions', () => ({ recoverWizardApprovalAction: mocks.recover }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => mocks.notify }))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem(wizardStorageKey(wizardOwner), JSON.stringify({ ...wizardSaved, step: 3 }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('recovers only the selected saved draft without another approval', async () => {
  mocks.recover.mockResolvedValue({
    success: true,
    value: { approved: true, planId: 'plan', revisionId: 'revision', revisionNumber: 1 },
  })
  await act(async () =>
    root.render(
      <DraftApprovalRecovery
        ownerId={wizardOwner}
        draftId={wizardSetup.draftId}
        goalId={wizardGoal.id}
      />,
    ),
  )
  await act(async () => host.querySelector('button')!.click())
  expect(mocks.recover).toHaveBeenCalledWith(
    { goalId: wizardGoal.id, draftId: wizardSetup.draftId, requestId: wizardArtifact.requestId },
    wizardSaved.text,
  )
  expect(mocks.replace).toHaveBeenCalledWith('/training/plan/plan?notice=training-plan-saved')
  expect(localStorage.getItem(wizardStorageKey(wizardOwner))).toBeNull()
})

it('checks a fitness-plan approval using a null goal and preserves explicit save recovery', async () => {
  localStorage.setItem(
    wizardStorageKey(wizardOwner),
    JSON.stringify({ ...wizardSaved, goalId: '', purpose: 'RUNNING_FITNESS', step: 3 }),
  )
  mocks.recover.mockResolvedValue({
    success: true,
    value: { approved: true, planId: 'fitness', revisionId: 'revision', revisionNumber: 1 },
  })
  await act(async () =>
    root.render(<DraftApprovalRecovery ownerId={wizardOwner} draftId={wizardSetup.draftId} />),
  )
  await act(async () => host.querySelector('button')!.click())
  expect(mocks.recover).toHaveBeenCalledWith(
    { goalId: null, draftId: wizardSetup.draftId, requestId: wizardArtifact.requestId },
    wizardSaved.text,
  )
  expect(mocks.replace).toHaveBeenCalledWith('/training/plan/fitness?notice=training-plan-saved')
})

it('does not redirect or delete the response if the receipt belongs to a different plan', async () => {
  mocks.recover.mockResolvedValue({
    success: true,
    value: { approved: true, planId: 'other', revisionId: 'revision', revisionNumber: 2 },
  })
  await act(async () =>
    root.render(
      <DraftApprovalRecovery
        ownerId={wizardOwner}
        draftId={wizardSetup.draftId}
        planId="selected"
      />,
    ),
  )
  await act(async () => host.querySelector('button')!.click())
  expect(mocks.replace).not.toHaveBeenCalled()
  expect(localStorage.getItem(wizardStorageKey(wizardOwner))).not.toBeNull()
  expect(mocks.notify).toHaveBeenCalledWith(
    'error',
    expect.stringContaining('could not be confirmed'),
    'plan-creation-error',
  )
})

it('retains divergent copies while removing copies identical to the confirmed response', async () => {
  const matching = localStorage.getItem(wizardStorageKey(wizardOwner))!
  const matchingKey = wizardGoalStorageKey(wizardOwner, wizardGoal.id)
  const differentKey = wizardDraftStorageKey(
    wizardOwner,
    wizardSetup.draftId,
    wizardSetup.version + 1,
  )
  const different = JSON.stringify({
    ...wizardSaved,
    step: 3,
    setup: { ...wizardSetup, version: wizardSetup.version + 1 },
    text: 'Unsubmitted edits from another tab',
  })
  localStorage.setItem(matchingKey, matching)
  localStorage.setItem(differentKey, different)
  mocks.recover.mockImplementation(async (_command, text) => ({
    success: true,
    value:
      text === wizardSaved.text
        ? { approved: true, planId: 'plan', revisionId: 'revision', revisionNumber: 1 }
        : null,
  }))
  await act(async () =>
    root.render(
      <DraftApprovalRecovery
        ownerId={wizardOwner}
        draftId={wizardSetup.draftId}
        goalId={wizardGoal.id}
      />,
    ),
  )
  await act(async () => host.querySelector('button')!.click())
  expect(mocks.replace).toHaveBeenCalledWith('/training/plan/plan?notice=training-plan-saved')
  expect(localStorage.getItem(wizardStorageKey(wizardOwner))).toBeNull()
  expect(localStorage.getItem(matchingKey)).toBeNull()
  expect(localStorage.getItem(differentKey)).toBe(different)
})
