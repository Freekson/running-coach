// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlanWizard, type PlanWizardProps } from './plan-wizard'
import {
  wizardArtifact,
  wizardGoal,
  wizardOwner,
  wizardPreview,
  wizardSaved,
  wizardSetup,
} from './plan-wizard.fixtures'
import { wizardDraftStorageKey, wizardGoalStorageKey, wizardStorageKey } from './wizard-state'
import { deletedDraftKey } from '../../../plans/browser-drafts'
import { estimateWorkout } from '@/lib/workout-estimate'
import { refreshChoice, refreshPreview, refreshSaved } from '../refresh/plan-refresh.fixtures'
import { unknownFeasibilityContext } from '@/lib/goal-feasibility.fixtures'

const notify = vi.hoisted(() => vi.fn())
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))
const notifications = () => notify.mock.calls.map((call) => call[1]).join('\n')

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}
let host: HTMLDivElement, root: Root
let props: PlanWizardProps
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-16T03:00:00Z'))
  notify.mockClear()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
  window.localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  props = {
    ownerId: wizardOwner,
    goals: [wizardGoal],
    onOpen: vi.fn().mockResolvedValue({ success: true, value: wizardSetup }),
    onExport: vi.fn().mockResolvedValue({ success: true, value: wizardArtifact }),
    onSchedule: vi.fn().mockResolvedValue({
      success: true,
      value: { version: 1, constraints: wizardSetup.constraints },
    }),
    onCreateGoal: vi.fn().mockResolvedValue(wizardGoal),
    onPreview: vi.fn().mockResolvedValue({ success: true, value: wizardPreview }),
    onApprove: vi.fn().mockResolvedValue({
      success: true,
      value: { approved: true, revisionNumber: 1, planId: 'plan', revisionId: 'revision' },
    }),
  }
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((el) => el.textContent === text)!
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
}
async function openGoalPicker() {
  const change = button('Change goal')
  if (change) await click(change)
  await click(host.querySelector('#wizard-goal')!)
}
async function render(saved = wizardSaved) {
  window.localStorage.setItem(
    wizardStorageKey(wizardOwner, props.refresh?.id),
    JSON.stringify(saved),
  )
  await act(async () => root.render(<PlanWizard {...props} />))
}

async function remount() {
  await act(async () => root.unmount())
  root = createRoot(host)
  await act(async () => root.render(<PlanWizard {...props} />))
}

it('resumes the selected server draft instead of an older local draft for the same goal', async () => {
  const selected = { ...wizardSetup, draftId: '00000000-0000-4000-8000-000000000556', version: 9 }
  props.resume = { goalId: wizardGoal.id, setup: selected }
  props.initialGoalId = wizardGoal.id
  const old = JSON.stringify(wizardSaved)
  localStorage.setItem(wizardStorageKey(wizardOwner), old)
  localStorage.setItem(wizardGoalStorageKey(wizardOwner, wizardGoal.id), old)
  await act(async () => root.render(<PlanWizard {...props} />))
  const resumedKey = wizardDraftStorageKey(wizardOwner, selected.draftId, selected.version)
  expect(JSON.parse(localStorage.getItem(resumedKey)!)).toMatchObject({ setup: selected, text: '' })
  expect(localStorage.getItem(wizardStorageKey(wizardOwner))).toBe(old)
  expect(localStorage.getItem(wizardGoalStorageKey(wizardOwner, wizardGoal.id))).toBe(old)
  expect(props.onOpen).not.toHaveBeenCalled()
})

it('restores matching draft inputs only at the server version and preserves stale copies', async () => {
  props.resume = { goalId: wizardGoal.id, setup: wizardSetup }
  const exact = wizardDraftStorageKey(wizardOwner, wizardSetup.draftId, wizardSetup.version)
  localStorage.setItem(exact, JSON.stringify(wizardSaved))
  await act(async () => root.render(<PlanWizard {...props} />))
  expect(JSON.parse(localStorage.getItem(exact)!).text).toBe(wizardSaved.text)
  props = {
    ...props,
    resume: { goalId: wizardGoal.id, setup: { ...wizardSetup, version: wizardSetup.version + 1 } },
  }
  await act(async () => root.render(<PlanWizard {...props} />))
  const fresh = wizardDraftStorageKey(wizardOwner, wizardSetup.draftId, wizardSetup.version + 1)
  expect(JSON.parse(localStorage.getItem(fresh)!).setup.version).toBe(wizardSetup.version + 1)
  expect(JSON.parse(localStorage.getItem(fresh)!).text).toBe('')
  expect(JSON.parse(localStorage.getItem(exact)!).text).toBe(wizardSaved.text)
})

it('opens a goal entry in the canonical wizard and preserves work for the previous goal', async () => {
  const selected = {
    ...wizardGoal,
    id: '00000000-0000-4000-8000-000000000099',
    name: 'Selected goal',
  }
  props.goals.push(selected)
  props.initialGoalId = selected.id
  await render()
  expect(host.querySelector('[aria-label="Selected training goal"] h3')?.textContent).toBe(
    selected.name,
  )
  expect(
    JSON.parse(localStorage.getItem(wizardGoalStorageKey(wizardOwner, wizardGoal.id))!).text,
  ).toBe(wizardSaved.text)
  expect(props.onOpen).not.toHaveBeenCalled()
  await click(button('Set training schedule'))
  expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ goalId: selected.id }))
})

it('preserves an unreadable legacy browser draft and offers recovery without opening server data', async () => {
  const key = wizardStorageKey(wizardOwner)
  localStorage.setItem(key, '{unreadable')
  await act(async () => root.render(<PlanWizard {...props} />))
  expect(host.textContent).toContain('Restore training draft')
  expect(button('Download browser draft')).toBeDefined()
  expect(localStorage.getItem(key)).toBe('{unreadable')
  expect(props.onOpen).not.toHaveBeenCalled()
  await click(button('Start a fresh draft'))
  expect(localStorage.getItem(key)).toBe('{unreadable')
  await click(button('Cancel'))
  expect(localStorage.getItem(key)).toBe('{unreadable')
  await click(button('Start a fresh draft'))
  await click(button('Start fresh'))
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ goalId: '', step: 1 })
  expect(props.onOpen).not.toHaveBeenCalled()
})

it('restores the selected goal schedule and response instead of duplicating form state', async () => {
  props.initialGoalId = wizardGoal.id
  localStorage.setItem(
    wizardGoalStorageKey(wizardOwner, wizardGoal.id),
    JSON.stringify(wizardSaved),
  )
  await render({ ...wizardSaved, goalId: '', setup: undefined, exportState: undefined, text: '' })
  expect(host.textContent).toContain('Import the ChatGPT response')
  expect(localStorage.getItem(wizardStorageKey(wizardOwner))).toContain(wizardSaved.setup!.draftId)
  expect(props.onOpen).not.toHaveBeenCalled()
})

it('offers view and update before an intentional second plan, with no automatic mutations', async () => {
  props.approvedPlans = [{ ...refreshChoice, goalId: wizardGoal.id }]
  await render({ ...wizardSaved, step: 1, setup: undefined, exportState: undefined })
  expect(host.querySelector('a[href="/training/plan/' + refreshChoice.id + '"]')?.textContent).toBe(
    'View plan',
  )
  expect(
    host.querySelector('a[href="/training/plan/refresh?planId=' + refreshChoice.id + '"]')
      ?.textContent,
  ).toBe('Update plan')
  expect(button('Set training schedule')).toBeUndefined()
  expect(props.onOpen).not.toHaveBeenCalled()
  expect(props.onApprove).not.toHaveBeenCalled()
  await click(button('Create another plan for this goal'))
  await click(button('Set training schedule'))
  expect(props.onOpen).toHaveBeenCalledWith(
    expect.objectContaining({ goalId: wizardGoal.id, createNewPlan: true }),
  )
})

it('shows a selected goal, compact navigation and one footer Continue associated with the setup form', async () => {
  await render({ ...wizardSaved, step: 1 })
  expect(host.querySelector('[aria-label="Selected training goal"] h3')?.textContent).toBe(
    wizardGoal.name,
  )
  expect(host.querySelector<HTMLDivElement>('#goal-selection')?.hidden).toBe(true)
  expect(button('Continue').getAttribute('form')).toBe('wizard-training-setup')
  expect(host.querySelector('form button[type="submit"]')).toBeNull()
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Draft saved locally')
  expect(host.querySelector('footer')?.textContent).toContain('Step 1 of 3')
  expect(host.querySelector('#experience')?.textContent).toContain('New to running')
  expect(button('Create a new goal')).toBeUndefined()
  await click(button('Change goal'))
  expect(button('Create a new goal')).toBeDefined()
  expect(host.querySelector<HTMLDivElement>('#goal-selection')?.hidden).toBe(false)
  await click(button('Keep current goal'))
  expect(button('Create a new goal')).toBeUndefined()
  expect(host.querySelector<HTMLDivElement>('#goal-selection')?.hidden).toBe(true)
})

it('RUN-38 reuses the wizard with fixed constraints, inspectable diffs and separate publication after explicit approval', async () => {
  props.refresh = refreshChoice
  props.onPreview = vi.fn().mockResolvedValue({ success: true, value: refreshPreview })
  props.publication = {
    onPreview: vi.fn().mockResolvedValue({
      success: true,
      value: { planId: refreshChoice.id, revisionId: 'revision', workouts: [], changes: [] },
    }),
    onSend: vi.fn(),
  }
  await render({ ...refreshSaved, step: 1 })
  expect(host.textContent).toContain('Update training plan')
  expect(host.textContent).toContain('Saved schedule: 3 sessions per week')
  expect(host.querySelector('#sessions')).toBeNull()
  expect(host.querySelector('#wizard-goal')).toBeNull()
  expect(button('Create a new goal')).toBeUndefined()
  expect(host.querySelector('#detail-start')).not.toBeNull()
  await submit()
  expect(props.onSchedule).not.toHaveBeenCalled()
  await click(button('Continue'))
  expect(host.textContent).toContain('1 added · 0 updated · 1 canceled')
  expect(host.textContent).toContain('Unchanged sessions (1)')
  expect(host.textContent).toContain('Changes to your current plan')
  expect(button('Save updated plan').disabled).toBe(false)
  await click(button('Save updated plan'))
  expect(props.onApprove).toHaveBeenCalledWith(
    expect.objectContaining({ approve: true }),
    refreshSaved.text,
  )
  expect(host.textContent).toContain('Separate Intervals.icu publication')
  expect(props.publication.onPreview).not.toHaveBeenCalled()
  expect(props.publication.onSend).not.toHaveBeenCalled()
  await click(button('Review Intervals.icu changes'))
  expect(props.publication.onPreview).toHaveBeenCalled()
  expect(props.publication.onSend).not.toHaveBeenCalled()
  expect(window.localStorage.getItem(wizardStorageKey(wizardOwner, refreshChoice.id))).toBeNull()
})

it('RUN-38 retains a stale refresh response and shows the server conflict without saving or publishing', async () => {
  props.refresh = refreshChoice
  props.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      valid: false,
      errors: [
        {
          severity: 'blocking',
          code: 'stale_request',
          path: ['requestId'],
          message: 'Plan changed',
          expected: 'Reload the approved plan and export a fresh request',
        },
      ],
      repairPrompt: null,
    },
  })
  await render(refreshSaved)
  await click(button('Continue'))
  expect(host.textContent).toContain('Reload the approved plan and export a fresh request')
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(refreshSaved.text)
  expect(props.onApprove).not.toHaveBeenCalled()
  expect(window.localStorage.getItem(wizardStorageKey(wizardOwner, refreshChoice.id))).toContain(
    refreshChoice.goalId,
  )
})

it('keeps the current plan without approving or publishing a proposed update and retains the draft', async () => {
  props.refresh = refreshChoice
  props.onPreview = vi.fn().mockResolvedValue({ success: true, value: refreshPreview })
  props.publication = { onPreview: vi.fn(), onSend: vi.fn() }
  await render(refreshSaved)
  await click(button('Continue'))
  const keep = [...host.querySelectorAll('a')].find(
    (link) => link.textContent === 'Keep current plan',
  )!
  expect(keep.getAttribute('href')).toBe(`/training/plan/${refreshChoice.id}`)
  const draft = localStorage.getItem(wizardStorageKey(wizardOwner, refreshChoice.id))
  keep.addEventListener('click', (event) => event.preventDefault())
  await click(keep)
  expect(props.onApprove).not.toHaveBeenCalled()
  expect(props.publication.onPreview).not.toHaveBeenCalled()
  expect(props.publication.onSend).not.toHaveBeenCalled()
  expect(localStorage.getItem(wizardStorageKey(wizardOwner, refreshChoice.id))).toBe(draft)
})
it('routes an incompatible goal refresh to new-plan creation while preserving the response', async () => {
  props.refresh = refreshChoice
  props.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      valid: false,
      errors: [
        {
          severity: 'blocking',
          code: 'goal_horizon_changed',
          path: ['goal', 'targetDate'],
          message: 'The goal date changed.',
          expected: 'Create a new training plan for the updated goal.',
        },
      ],
      repairPrompt: null,
    },
  })
  await render(refreshSaved)
  await click(button('Continue'))
  const link = [...host.querySelectorAll<HTMLAnchorElement>('a')].find(
    (element) => element.textContent === 'Create a new plan for the updated goal',
  )
  expect(link?.getAttribute('href')).toBe('/training/plan/new')
  expect(host.textContent).not.toContain(
    'Return to step 1 and reopen the draft, then export a fresh request.',
  )
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(refreshSaved.text)
  expect(props.onApprove).not.toHaveBeenCalled()
})
async function enter(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype,
      'value',
    )!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const submit = async () => {
  await act(async () =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((finish, fail) => {
    resolve = finish
    reject = fail
  })
  return { promise, resolve, reject }
}
async function upload(file: File) {
  const input = host.querySelector<HTMLInputElement>('#plan-response-file')!
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
}

it('preserves the entire saved draft when the current goal is selected again', async () => {
  await render({ ...wizardSaved, step: 1 })
  const before = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
  await openGoalPicker()
  await click(host.querySelector('[role="option"][aria-selected="true"]')!)
  expect(JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)).toEqual(before)
  await enter(host.querySelector('#sessions')!, '2')
  const edited = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
  await openGoalPicker()
  await click(host.querySelector('[role="option"][aria-selected="true"]')!)
  expect(JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)).toEqual(edited)
  expect(host.querySelector<HTMLInputElement>('#sessions')?.value).toBe('2')
  expect(button('Continue')).toBeDefined()
})

it('waits for a delayed file read and approves only the response that was previewed', async () => {
  const reading = deferred<string>()
  const preview = structuredClone(wizardPreview)
  if (preview.preview.response.mode !== 'initial') throw new Error('Expected initial fixture')
  const workout = preview.preview.response.workouts[0]
  workout.definition.name = 'Replacement 40-minute workout'
  const step = workout.definition.steps[0]
  if (step.type !== 'step' || step.termination.type !== 'time')
    throw new Error('Expected timed step')
  step.termination.durationSeconds = 2400
  preview.preview.sessions[0].estimate = estimateWorkout(workout.definition)
  preview.preview.warnings = []
  preview.preview.review.unacknowledgedWarningIds = []
  preview.preview.review.readyForExplicitApproval = true
  props.onPreview = vi.fn().mockResolvedValue({ success: true, value: preview })
  const replacement = JSON.stringify(preview.preview.response)
  await render()
  const file = new File(['replacement'], 'replacement.json', { type: 'application/json' })
  Object.defineProperty(file, 'text', { value: () => reading.promise })
  await upload(file)
  expect(button('Continue').disabled).toBe(true)
  expect(button('Continue').getAttribute('aria-busy')).toBe('true')
  expect(button('Continue').querySelector('.button__spinner')).not.toBeNull()
  expect(host.textContent).not.toContain('Reading response file')
  expect(host.querySelector('#plan-response')?.closest('details')?.open).toBe(false)
  expect(button('Back to Goal & Schedule').disabled).toBe(true)
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.disabled).toBe(true)
  await click(button('Continue'))
  expect(props.onPreview).not.toHaveBeenCalled()
  await act(async () => reading.resolve(replacement))
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(replacement)
  expect(button('Continue').hasAttribute('aria-busy')).toBe(false)
  expect(host.querySelector('#plan-response')?.closest('details')?.open).toBe(false)
  expect(props.onApprove).not.toHaveBeenCalled()
  await click(button('Continue'))
  expect(props.onPreview).toHaveBeenCalledWith(expect.any(Object), replacement)
  expect(host.textContent).toContain('Replacement 40-minute workout')
  expect(host.textContent).toContain('40:00')
  await click(button('Save training plan'))
  expect(props.onApprove).toHaveBeenCalledWith(
    expect.objectContaining({ approve: true }),
    replacement,
  )
})

it('preserves response text and unlocks controls after a failed file read', async () => {
  const reading = deferred<string>()
  await render()
  const file = new File(['unreadable'], 'response.json', { type: 'application/json' })
  Object.defineProperty(file, 'text', { value: () => reading.promise })
  await upload(file)
  expect(button('Continue').disabled).toBe(true)
  await act(async () => reading.reject(new Error('Unreadable file')))
  expect(notifications()).toContain('The file could not be read')
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
  expect(button('Continue').disabled).toBe(false)
  expect(button('Back to Goal & Schedule').disabled).toBe(false)
  expect(props.onApprove).not.toHaveBeenCalled()
})

it('discards a pending preview when its export inputs are invalidated', async () => {
  const checking = deferred<Awaited<ReturnType<PlanWizardProps['onPreview']>>>()
  props.onPreview = vi.fn().mockReturnValue(checking.promise)
  await render()
  await click(button('Continue'))
  const consent = [...host.querySelectorAll('label')]
    .find((label) => label.textContent?.includes('Include stored sleep'))!
    .querySelector('input')!
  await click(consent)
  await act(async () => checking.resolve({ success: true, value: wizardPreview }))
  expect(host.textContent).toContain('Step 2: Export / Chat / Import')
  expect(button('Save training plan')).toBeUndefined()
  expect(props.onApprove).not.toHaveBeenCalled()
})

it.each(['Include stored sleep', 'Include saved pain'])(
  'reuses the issued request and response after undoing %s without exporting again',
  async (label) => {
    await render()
    const option = [...host.querySelectorAll('label')]
      .find((item) => item.textContent?.includes(label))!
      .querySelector('input')!
    expect(button('Continue').disabled).toBe(false)
    await click(option)
    expect(button('Continue').disabled).toBe(true)
    expect(host.querySelector<HTMLInputElement>('#plan-response-file')?.disabled).toBe(true)
    await click(option)
    expect(button('Continue').disabled).toBe(false)
    expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
    expect(props.onExport).not.toHaveBeenCalled()
    const saved = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
    expect(saved.exportState.result.requestId).toBe(wizardArtifact.requestId)
    await click(button('Continue'))
    expect(props.onPreview).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: wizardArtifact.requestId }),
      wizardSaved.text,
    )
    expect(host.textContent).toContain('Step 3: Review & save')
    expect(props.onApprove).not.toHaveBeenCalled()
  },
)

it('requires both optional choices to match before restoring the issued request', async () => {
  await render()
  const [recovery, limitations] = [
    ...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  ]
  await click(recovery)
  await click(limitations)
  await click(recovery)
  expect(button('Continue').disabled).toBe(true)
  await click(limitations)
  expect(button('Continue').disabled).toBe(false)
  expect(props.onExport).not.toHaveBeenCalled()
  await click(button('Copy prompt'))
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(wizardArtifact.prompt)
  expect(props.onExport).not.toHaveBeenCalled()
})

it.each(['Include stored sleep', 'Include saved pain'])(
  'restores the original request after leaving and undoing %s',
  async (label) => {
    await render()
    const option = () =>
      [...host.querySelectorAll('label')]
        .find((item) => item.textContent?.includes(label))!
        .querySelector('input')!
    await click(option())
    const changed = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
    expect(changed.exportState.result).toBeUndefined()
    expect(changed.exportState.preparedRequest.artifact.requestId).toBe(wizardArtifact.requestId)
    await remount()
    expect(option().checked).toBe(true)
    expect(button('Continue').disabled).toBe(true)
    await click(option())
    expect(button('Continue').disabled).toBe(false)
    expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
    expect(props.onExport).not.toHaveBeenCalled()
    const restored = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
    expect(restored.exportState.result.requestId).toBe(wizardArtifact.requestId)
    expect(restored.exportState.preparedRequest).toBeUndefined()
    await click(button('Continue'))
    expect(props.onPreview).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: wizardArtifact.requestId }),
      wizardSaved.text,
    )
    expect(host.textContent).toContain('Step 3: Review & save')
  },
)

it('keeps changed optional choices inactive across reload until both are undone', async () => {
  await render()
  const options = () => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
  await click(options()[0])
  await click(options()[1])
  await click(options()[0])
  await remount()
  expect(button('Continue').disabled).toBe(true)
  await click(options()[1])
  expect(button('Continue').disabled).toBe(false)
  expect(props.onExport).not.toHaveBeenCalled()
})

it('never restores a superseded request after exporting different health choices', async () => {
  const nextId = '00000000-0000-4000-8000-000000000777'
  const nextArtifact = {
    ...wizardArtifact,
    requestId: nextId,
    json: wizardArtifact.json.replaceAll(wizardArtifact.requestId, nextId),
    prompt: wizardArtifact.prompt.replaceAll(wizardArtifact.requestId, nextId),
  }
  props.onExport = vi.fn().mockResolvedValue({ success: true, value: nextArtifact })
  await render()
  const recovery = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await click(recovery())
  await click(button('Copy prompt'))
  expect(props.onExport).toHaveBeenCalledOnce()
  await click(recovery())
  await remount()
  expect(button('Continue').disabled).toBe(true)
  await click(recovery())
  expect(button('Continue').disabled).toBe(false)
  await click(button('Copy prompt'))
  expect(props.onExport).toHaveBeenCalledOnce()
  expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(nextArtifact.prompt)
  const saved = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
  expect(saved.exportState.result.requestId).toBe(nextId)
})

it('does not resurrect a request after a failed attempt to issue its replacement', async () => {
  props.onExport = vi.fn().mockResolvedValue({ success: false, error: 'Request failed.' })
  await render()
  const recovery = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await click(recovery())
  await click(button('Copy prompt'))
  await remount()
  await click(recovery())
  expect(button('Continue').disabled).toBe(true)
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
})

it('does not restore an old request by undoing consent after the schedule changes', async () => {
  await render()
  const recovery = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await click(recovery)
  await click(button('Back to Goal & Schedule'))
  await enter(host.querySelector('#duration')!, '45')
  await submit()
  await remount()
  const restoredRecovery = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await click(restoredRecovery)
  expect(button('Continue').disabled).toBe(true)
  expect(props.onExport).not.toHaveBeenCalled()
})

it('guides a user with no goals through unnamed goal creation, constraints, manual exchange and explicit approval', async () => {
  props.goals = []
  props.onCreateGoal = vi.fn().mockResolvedValue({ ...wizardGoal, name: 'Run 12.345 km' })
  await act(async () => root.render(<PlanWizard {...props} />))
  expect(host.textContent).toContain('Step 1: Goal & Training Schedule')
  await click(button('Create a new goal'))
  const dialog = host.querySelector('dialog')!
  expect(dialog.querySelector<HTMLInputElement>('input[id$="-name"]')!.required).toBe(false)
  await enter(dialog.querySelector('input[type="number"]')!, '12.345')
  await act(async () =>
    dialog
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
  expect(props.onCreateGoal).toHaveBeenCalledWith(
    expect.objectContaining({ name: '', type: 'PERFORMANCE', distanceKm: '12.345' }),
  )
  expect(host.textContent).toContain('Run 12.345 km')
  await click(button('Set training schedule'))
  await submit()
  expect(host.textContent).toContain('Step 2: Export / Chat / Import')
  expect(props.onExport).not.toHaveBeenCalled()
  await submit()
  expect(button('Copy prompt')).toBeDefined()
  expect(props.onApprove).not.toHaveBeenCalled()
  await enter(host.querySelector('#plan-response')!, wizardSaved.text)
  await click(button('Continue'))
  expect(host.textContent).toContain('Step 3: Review & save')
  expect(host.textContent).toContain('Gradual base')
  expect(host.querySelector('[aria-label="Rest / recovery day"]')).not.toBeNull()
  expect(host.textContent).toContain('Synthetic easy run')
  const approve = button('Save training plan')
  const footer = host.querySelector('footer')!
  expect(footer.textContent).toContain('Step 3 of 3')
  expect(button('Back to ChatGPT').closest('footer')).toBe(footer)
  expect(approve.closest('footer')).toBe(footer)
  expect(approve.disabled).toBe(false)
  expect(
    [...host.querySelectorAll('input[type="checkbox"]')].filter((el) => !el.closest('[hidden]')),
  ).toHaveLength(0)
  await click(approve)
  expect(props.onApprove).toHaveBeenCalledWith(
    expect.objectContaining({
      approve: true,
      acknowledgedWarningIds: [wizardPreview.preview.warnings[0].id],
    }),
    wizardSaved.text,
  )
  expect(host.textContent).toContain('Training plan saved')
  expect(window.localStorage.getItem(wizardStorageKey(wizardOwner))).toBeNull()
  expect(window.localStorage.getItem(wizardGoalStorageKey(wizardOwner, wizardGoal.id))).toBeNull()
})
it('restores response text after a failed validation and keeps a repair prompt available', async () => {
  props.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      valid: false,
      errors: [
        {
          path: ['workouts', 0],
          message: 'Invalid workout',
          expected: 'Return a valid canonical workout',
        },
      ],
      repairPrompt: 'Synthetic repair prompt',
    },
  })
  await render()
  await click(button('Continue'))
  expect(host.textContent).toContain('Response needs changes')
  expect(host.querySelector<HTMLTextAreaElement>('#repair-prompt')?.value).toBe(
    'Synthetic repair prompt',
  )
  expect(props.onApprove).not.toHaveBeenCalled()
  await act(async () => root.unmount())
  root = createRoot(host)
  await act(async () => root.render(<PlanWizard {...props} />))
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
})
it('restores review input but requires revalidation before an explicit save', async () => {
  await render({ ...wizardSaved, step: 3 })
  expect(button('Save training plan')).toBeUndefined()
  expect(props.onPreview).not.toHaveBeenCalled()
  await click(button('Revalidate saved response'))
  expect(button('Save training plan').disabled).toBe(false)
  expect(props.onApprove).not.toHaveBeenCalled()
})
it('requires another deliberate save if the server returns new load concerns', async () => {
  const updated = structuredClone(wizardPreview)
  updated.preview.warnings = [
    {
      ...updated.preview.warnings[0],
      id: 'fedcba987654fedcba987654',
      code: 'frequency_jump',
      message: 'New running-frequency concern',
    },
  ]
  updated.preview.review.unacknowledgedWarningIds = [updated.preview.warnings[0].id]
  props.onApprove = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { approved: false, validation: updated } })
    .mockResolvedValueOnce({
      success: true,
      value: { approved: true, planId: 'plan', revisionId: 'revision', revisionNumber: 1 },
    })
  await render()
  await click(button('Continue'))
  expect(props.onApprove).not.toHaveBeenCalled()
  await click(button('Save training plan'))
  expect(props.onApprove).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('More running days')
  expect(host.textContent).not.toContain('Training plan saved')
  expect(props.onApprove).toHaveBeenLastCalledWith(
    expect.objectContaining({ acknowledgedWarningIds: [wizardPreview.preview.warnings[0].id] }),
    wizardSaved.text,
  )
  await click(button('Save training plan'))
  expect(props.onApprove).toHaveBeenCalledTimes(2)
  expect(props.onApprove).toHaveBeenLastCalledWith(
    expect.objectContaining({
      approve: true,
      acknowledgedWarningIds: [updated.preview.warnings[0].id],
    }),
    wizardSaved.text,
  )
  expect(host.querySelector('a[href="/training/plan/plan"]')?.textContent).toBe(
    'View training plan',
  )
})
it('keeps one account draft out of another account session', async () => {
  await render()
  await click(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!)
  const ownerDraft = window.localStorage.getItem(wizardStorageKey(wizardOwner))!
  expect(JSON.parse(ownerDraft).exportState.preparedRequest.artifact.requestId).toBe(
    wizardArtifact.requestId,
  )
  props.ownerId = 'another-user'
  await remount()
  expect(host.textContent).toContain('Step 1: Goal & Training Schedule')
  expect(host.querySelector('#plan-response')).toBeNull()
  expect(button('Copy prompt')).toBeUndefined()
  expect(window.localStorage.getItem(wizardStorageKey(wizardOwner))).toBe(ownerDraft)
})
it('preserves the draft on approval failure and explains storage failures', async () => {
  props.onApprove = vi
    .fn()
    .mockResolvedValue({ success: false, error: 'Draft changed. Reopen and export again.' })
  await render()
  await click(button('Continue'))
  await click(button('Save training plan'))
  expect(notifications()).toContain('Draft changed')
  expect(JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!).text).toBe(
    wizardSaved.text,
  )
  await act(async () => root.unmount())
  root = createRoot(host)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Quota')
  })
  await act(async () => root.render(<PlanWizard {...props} />))
  expect(notifications()).toContain('Browser storage is unavailable or full')
})

it('persists unsaved constraints and carries the saved version into export', async () => {
  const constraints = { ...wizardSetup.constraints, sessionsPerWeek: 2 }
  props.onSchedule = vi
    .fn()
    .mockResolvedValue({ success: true, value: { version: 1, constraints } })
  await render({ ...wizardSaved, step: 1 })
  await enter(host.querySelector('#sessions')!, '2')
  const stored = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
  expect(stored.exportState.constraints.sessionsPerWeek).toBe(2)
  expect(stored.exportState.result).toBeUndefined()
  await submit()
  expect(props.onSchedule).toHaveBeenCalledWith(
    expect.objectContaining({ expectedVersion: 0, constraints }),
  )
  await submit()
  expect(props.onExport).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 1 }))
})

it.each([2, 3] as const)(
  'preserves the issued request when returning from step %s through unchanged constraints',
  async (step) => {
    await render({ ...wizardSaved, step })
    if (step === 3) await click(button('Back to ChatGPT'))
    await click(button('Back to Goal & Schedule'))
    await submit()
    expect(props.onSchedule).not.toHaveBeenCalled()
    expect(props.onExport).not.toHaveBeenCalled()
    expect(button('Copy prompt')).toBeDefined()
    const saved = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
    expect(saved.exportState.result).toEqual(wizardArtifact)
    expect(saved.text).toBe(wizardSaved.text)
    expect(button('Continue').disabled).toBe(false)
    await click(button('Continue'))
    expect(props.onPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: wizardArtifact.requestId,
        draftId: wizardSetup.draftId,
        goalId: wizardGoal.id,
      }),
      wizardSaved.text,
    )
    expect(host.textContent).toContain('Step 3: Review & save')
    expect(props.onApprove).not.toHaveBeenCalled()
  },
)

it('still requires a fresh export after changing the detail window in step 1', async () => {
  await render()
  await click(button('Back to Goal & Schedule'))
  await click(host.querySelector('#window-length')!)
  await click(
    [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === 'Next 3 weeks',
    )!,
  )
  await submit()
  expect(props.onSchedule).not.toHaveBeenCalled()
  expect(props.onExport).not.toHaveBeenCalled()
  expect(button('Copy prompt')).toBeDefined()
  expect(button('Continue').disabled).toBe(true)
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
})

it('does not offer to reopen the active draft and preserves unchanged work', async () => {
  await render()
  expect(button('Copy prompt')).toBeDefined()
  await click(button('Back to Goal & Schedule'))
  expect(button('Reopen saved draft')).toBeUndefined()
  expect(button('Reopen current draft')).toBeUndefined()
  expect(button('Set training schedule')).toBeUndefined()
  expect(window.localStorage.getItem(wizardStorageKey(wizardOwner))).toContain(wizardSetup.draftId)
  await submit()
  expect(button('Copy prompt')).toBeDefined()
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
  expect(button('Continue').disabled).toBe(false)
})

const backgrounds = [
  ['unknown', 'Not specified'],
  ['new_runner', 'New to running'],
  ['returning_runner', 'Returning after a break'],
  ['currently_training', 'Currently training regularly'],
] as const

it.each(backgrounds)(
  'collects %s once in step 1 and restores it before consented export without inferring first-ever',
  async (experience, label) => {
    await render({ ...wizardSaved, step: 1 })
    await click(host.querySelector('#experience')!)
    await click(
      [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent === label,
      )!,
    )
    expect(host.querySelector('#first-ever')).toBeNull()
    const stored = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
    expect(stored.exportState.background).toEqual({ experience, firstWorkoutEver: null })
    expect(stored.exportState.consent.athleteReport).toBe(true)
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(<PlanWizard {...props} />))
    expect(host.querySelector('#experience')?.textContent).toContain(label)
    await submit()
    expect(host.querySelector('#experience')).toBeNull()
    expect(host.querySelector('#first-ever')).toBeNull()
    await submit()
    expect(props.onExport).toHaveBeenCalledWith(
      expect.objectContaining({
        background: { experience, firstWorkoutEver: null },
        consent: expect.objectContaining({
          recordedActivityMetrics: true,
          activityHeartRate: true,
          recordedLaps: true,
          athleteReport: true,
          recovery: false,
          limitationsOrFatigue: false,
        }),
      }),
    )
    const consent = [...host.querySelectorAll('label')]
      .find((item) => item.textContent?.includes('Include stored sleep'))!
      .querySelector('input')!
    await click(consent)
    await submit()
    expect(props.onExport).toHaveBeenCalledWith(
      expect.objectContaining({
        consent: expect.objectContaining({ athleteReport: true, recovery: true }),
      }),
    )
    expect(vi.mocked(props.onExport).mock.calls.at(-1)![0].background).toEqual({
      experience,
      firstWorkoutEver: null,
    })
    await click(button('Back to Goal & Schedule'))
    expect(host.querySelector('#experience')?.textContent).toContain(label)
    expect(host.querySelectorAll('#experience')).toHaveLength(1)
  },
)

it('automatically restores saved work when selecting a goal and preserves the goal being left', async () => {
  const otherGoal = {
    ...wizardGoal,
    id: '00000000-0000-4000-8000-000000000103',
    name: 'Second goal',
  }
  props.goals = [wizardGoal, otherGoal]
  await render({ ...wizardSaved, step: 1 })
  await enter(host.querySelector('#sessions')!, '2')
  await openGoalPicker()
  await click(
    [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === otherGoal.name,
    )!,
  )
  expect(button('Reopen saved draft')).toBeUndefined()
  expect(host.querySelector('#sessions')).toBeNull()
  expect(host.querySelector('dialog[open]')).toBeNull()
  await openGoalPicker()
  await click(
    [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === wizardGoal.name,
    )!,
  )
  expect(host.textContent).not.toContain('Saved work for this goal is available')
  expect(props.onOpen).not.toHaveBeenCalled()
  expect(host.querySelector('#sessions')).not.toBeNull()
  expect(host.querySelector<HTMLInputElement>('#sessions')?.value).toBe('2')
  expect(host.querySelector('dialog[open]')).toBeNull()
  const saved = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
  expect(saved.text).toBe(wizardSaved.text)
  expect(saved.exportState.background).toEqual(wizardSaved.exportState!.background)
  expect(button('Reopen saved draft')).toBeUndefined()
})

it('confirms a goal switch only when unsaved current work cannot be preserved', async () => {
  const otherGoal = {
    ...wizardGoal,
    id: '00000000-0000-4000-8000-000000000103',
    name: 'Second goal',
  }
  props.goals = [wizardGoal, otherGoal]
  window.localStorage.setItem(
    wizardGoalStorageKey(wizardOwner, otherGoal.id),
    JSON.stringify({
      ...wizardSaved,
      goalId: otherGoal.id,
      text: 'Saved second-goal response',
      setup: {
        ...wizardSetup,
        goalName: otherGoal.name,
        draftId: '00000000-0000-4000-8000-000000000104',
      },
    }),
  )
  await render({ ...wizardSaved, step: 1 })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Quota')
  })
  await enter(host.querySelector('#sessions')!, '2')
  const chooseOther = async () => {
    await openGoalPicker()
    await click(
      [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent === otherGoal.name,
      )!,
    )
  }
  await chooseOther()
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Switch goals without saving?')
  expect(host.querySelector('#wizard-goal')?.textContent).toContain(wizardGoal.name)
  expect(host.querySelector<HTMLInputElement>('#sessions')?.value).toBe('2')
  await click(button('Cancel'))
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(host.querySelector<HTMLInputElement>('#sessions')?.value).toBe('2')
  await chooseOther()
  await click(button('Switch goals'))
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(host.querySelector('#wizard-goal')?.textContent).toContain(otherGoal.name)
  await submit()
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(
    'Saved second-goal response',
  )
  expect(props.onOpen).not.toHaveBeenCalled()
})

it('does not recover another account or mismatched goal from browser storage', async () => {
  window.localStorage.setItem(
    wizardGoalStorageKey('another-user', wizardGoal.id),
    JSON.stringify(wizardSaved),
  )
  window.localStorage.setItem(
    wizardGoalStorageKey(wizardOwner, wizardGoal.id),
    JSON.stringify({
      ...wizardSaved,
      goalId: 'another-goal',
    }),
  )
  await act(async () => root.render(<PlanWizard {...props} />))
  await openGoalPicker()
  await click(
    [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === wizardGoal.name,
    )!,
  )
  expect(button('Reopen saved draft')).toBeUndefined()
  expect(host.querySelector('#sessions')).toBeNull()
})

it('keeps both goal drafts intact when reading the target fails and restores it on retry', async () => {
  const otherGoal = {
    ...wizardGoal,
    id: '00000000-0000-4000-8000-000000000103',
    name: 'Second goal',
  }
  props.goals = [wizardGoal, otherGoal]
  const targetKey = wizardGoalStorageKey(wizardOwner, otherGoal.id)
  const target = {
    ...wizardSaved,
    goalId: otherGoal.id,
    setup: { ...wizardSetup, goalName: otherGoal.name },
    text: 'Saved second-goal response',
  }
  window.localStorage.setItem(targetKey, JSON.stringify(target))
  await render({ ...wizardSaved, step: 1 })
  const current = window.localStorage.getItem(wizardStorageKey(wizardOwner))
  const originalRead = Storage.prototype.getItem
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
    this: Storage,
    key,
  ) {
    if (key === targetKey) throw new DOMException('Unavailable', 'SecurityError')
    return originalRead.call(this, key)
  })
  await openGoalPicker()
  await click(
    [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === otherGoal.name,
    )!,
  )
  expect(notifications()).toContain('saved draft for this goal could not be read')
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(host.querySelector('#wizard-goal')?.textContent).toContain(wizardGoal.name)
  expect(button('Set training schedule')).toBeUndefined()
  expect(window.localStorage.getItem(wizardStorageKey(wizardOwner))).toBe(current)
  read.mockRestore()
  expect(JSON.parse(window.localStorage.getItem(targetKey)!)).toEqual(target)
  await click(host.querySelector('#wizard-goal')!)
  await click(
    [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === otherGoal.name,
    )!,
  )
  await submit()
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(target.text)
  expect(props.onOpen).not.toHaveBeenCalled()
})

it('does not autosave an empty draft after an initial storage read failure and supports retry', async () => {
  const key = wizardStorageKey(wizardOwner)
  const original = JSON.stringify(wizardSaved)
  window.localStorage.setItem(key, original)
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('Unavailable', 'SecurityError')
  })
  const write = vi.spyOn(Storage.prototype, 'setItem')
  await act(async () => root.render(<PlanWizard {...props} />))
  expect(notifications()).toContain('Your saved draft could not be read')
  expect(button('Retry loading draft')).toBeDefined()
  expect(host.querySelector('#wizard-goal')).toBeNull()
  expect(write).not.toHaveBeenCalled()
  await click(button('Retry loading draft'))
  expect(write).not.toHaveBeenCalled()
  read.mockRestore()
  expect(window.localStorage.getItem(key)).toBe(original)
  await click(button('Retry loading draft'))
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
  expect(button('Copy prompt')).toBeDefined()
  expect(props.onOpen).not.toHaveBeenCalled()
})

it.each(['initial load', 'goal selection'])(
  'uses the current goal date on %s and preserves response text while requiring a fresh export',
  async (entry) => {
    const saved = {
      ...wizardSaved,
      setup: { ...wizardSetup, goalDate: '2026-11-20' },
    }
    if (entry === 'initial load') await render(saved)
    else {
      window.localStorage.setItem(
        wizardGoalStorageKey(wizardOwner, wizardGoal.id),
        JSON.stringify(saved),
      )
      await act(async () => root.render(<PlanWizard {...props} />))
      await openGoalPicker()
      await click(
        [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
          (option) => option.textContent === wizardGoal.name,
        )!,
      )
    }
    expect(host.textContent).toContain('Step 1: Goal & Training Schedule')
    const restored = JSON.parse(window.localStorage.getItem(wizardStorageKey(wizardOwner))!)
    expect(restored.setup.goalDate).toBe(wizardGoal.targetDate)
    expect(restored.exportState.result).toBeUndefined()
    expect(restored.text).toBe(wizardSaved.text)
    await submit()
    expect(host.textContent).toContain('Step 2: Export / Chat / Import')
    expect(button('Copy prompt')).toBeDefined()
    expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
    expect(props.onExport).not.toHaveBeenCalled()
    await submit()
    expect(props.onExport).toHaveBeenCalledOnce()
    expect(button('Copy prompt')).toBeDefined()
    expect(props.onOpen).not.toHaveBeenCalled()
  },
)

it('bounds uploads, reads files without approving, and invalidates earlier review', async () => {
  await render()
  const fileInput = host.querySelector<HTMLInputElement>('#plan-response-file')!
  const oversized = new File(['x'.repeat(131073)], 'too-large.json', { type: 'application/json' })
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [oversized] })
  await act(async () => fileInput.dispatchEvent(new Event('change', { bubbles: true })))
  expect(notifications()).toContain('no larger than 128 KB')
  expect(props.onApprove).not.toHaveBeenCalled()
  const file = new File(['{broken response'], 'response.json', { type: 'application/json' })
  Object.defineProperty(file, 'text', { value: async () => '{broken response' })
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
  await act(async () => fileInput.dispatchEvent(new Event('change', { bubbles: true })))
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe('{broken response')
  expect(props.onPreview).not.toHaveBeenCalled()
  expect(props.onApprove).not.toHaveBeenCalled()
})

it('keeps navigation and import disabled while issuing the request', async () => {
  let finish: (value: Awaited<ReturnType<PlanWizardProps['onExport']>>) => void = () => {}
  props.onExport = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await render({ ...wizardSaved, exportState: { ...wizardSaved.exportState!, result: undefined } })
  await submit()
  expect(button('Back to Goal & Schedule').disabled).toBe(true)
  expect(button('Continue').disabled).toBe(true)
  expect(host.querySelector('[aria-disabled="true"]')?.textContent).toBe('Back to Plans')
  await act(async () => finish({ success: true, value: wizardArtifact }))
  expect(button('Back to Goal & Schedule').disabled).toBe(false)
})

it('blocks the canonical wizard export and continuation for a confirmed novice marathon deadline', async () => {
  props.goals = [{ ...wizardGoal, type: 'COMPLETION', distanceMeters: 42195 }]
  props.feasibilityContext = {
    ...unknownFeasibilityContext,
    today: wizardSetup.today,
    background: 'new_runner',
  }
  await render()
  expect(host.querySelector('[aria-label="Goal feasibility"]')?.textContent).toContain(
    'Adjust this target',
  )
  expect(button('Copy prompt').disabled).toBe(true)
  expect(button('Download JSON').disabled).toBe(true)
  expect(button('Continue').disabled).toBe(true)
  expect(host.querySelector(`a[href="/goals/${wizardGoal.id}/edit"]`)?.textContent).toBe(
    'Revise goal',
  )
  expect(props.onExport).not.toHaveBeenCalled()
})

it('offers goal revision or a separate starter plan for a blocked update without changing the existing plan', async () => {
  props.refresh = refreshChoice
  props.goals = [{ ...wizardGoal, type: 'COMPLETION', distanceMeters: 42195 }]
  props.feasibilityContext = {
    ...unknownFeasibilityContext,
    today: wizardSetup.today,
    background: 'new_runner',
  }
  await render({ ...refreshSaved, step: 1 })
  expect(host.querySelector('[aria-label="Goal feasibility"]')?.textContent).toContain(
    'Adjust this target',
  )
  expect(button('Continue').disabled).toBe(true)
  const starter = [...host.querySelectorAll('a')].find(
    (link) => link.textContent === 'Create a starter plan',
  )!
  expect(starter.getAttribute('href')).toBe('/training/plan/new')
  expect(button('Create a starter goal')).toBeUndefined()
  expect(props.onCreateGoal).not.toHaveBeenCalled()
  expect(props.onApprove).not.toHaveBeenCalled()
  expect(
    JSON.parse(localStorage.getItem(wizardStorageKey(wizardOwner, refreshChoice.id))!).goalId,
  ).toBe(refreshChoice.goalId)
})

it('keeps safe planning accessible with unknown evidence and only recommends an optional easy assessment', async () => {
  props.feasibilityContext = { ...unknownFeasibilityContext, today: wizardSetup.today }
  await render({
    ...wizardSaved,
    exportState: {
      ...wizardSaved.exportState!,
      background: { experience: 'unknown', firstWorkoutEver: null },
    },
  })
  expect(host.textContent).toContain('Assessment limited')
  expect(host.textContent).toContain('short, easy assessment')
  expect(button('Continue').disabled).toBe(false)
  expect(button('Copy prompt').disabled).toBe(false)
  expect(props.onExport).not.toHaveBeenCalled()
  expect(props.onApprove).not.toHaveBeenCalled()
})

it('presents three numbered steps, visible optional health choices and file-first import without diagnostics', async () => {
  await render({
    ...wizardSaved,
    text: '',
    exportState: { ...wizardSaved.exportState!, result: undefined },
  })
  expect(host.querySelectorAll('ol:not([aria-label]) > li')).toHaveLength(3)
  const optionalHealth = [...host.querySelectorAll('fieldset')].find(
    (item) => item.querySelector('legend')?.textContent === 'Optional health data',
  )!
  expect(optionalHealth.closest('details')).toBeNull()
  expect(optionalHealth.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
  const paste = host.querySelector('#plan-response')!.closest('details')!
  expect(paste.open).toBe(false)
  expect(host.querySelector('#plan-response-file')).not.toBeNull()
  const footer = host.querySelector('footer')!
  expect(footer.textContent).toContain('Step 2 of 3')
  expect(host.textContent).not.toContain('Save & exit')
  expect(footer.querySelector('button:last-child')?.textContent).toContain('Continue')
  expect(button('Continue').closest('footer')).toBe(footer)
  expect(button('Back to Goal & Schedule').closest('footer')).toBe(footer)
  expect(host.querySelector('#copy-prompt')).toBeNull()
  expect(host.querySelector('pre')).toBeNull()
  for (const text of [
    'No OpenAI API key',
    'Automatic generation',
    'Garmin sync',
    'Saved request',
    'Recorded history coverage',
    'Copy-ready prompt',
  ]) {
    expect(host.textContent).not.toContain(text)
  }
  await click(paste.querySelector('summary')!)
  expect(paste.open).toBe(true)
  await enter(host.querySelector('#plan-response')!, wizardSaved.text)
  await click(button('Back to Goal & Schedule'))
  expect(host.querySelector('footer')?.textContent).toContain('Save & exit')
  await submit()
  expect(host.querySelector<HTMLTextAreaElement>('#plan-response')?.value).toBe(wizardSaved.text)
  expect(props.onApprove).not.toHaveBeenCalled()
})

it('never recreates a server-deleted draft from an older open wizard tab', async () => {
  await render()
  const key = wizardStorageKey(wizardOwner)
  localStorage.setItem(deletedDraftKey(wizardOwner, wizardSetup.draftId), 'deleted')
  localStorage.removeItem(key)
  localStorage.removeItem(wizardGoalStorageKey(wizardOwner, wizardGoal.id))
  const area = host.querySelector<HTMLTextAreaElement>('textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(area, 'new work from a stale tab')
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(localStorage.getItem(key)).toBeNull()
  expect(localStorage.getItem(wizardGoalStorageKey(wizardOwner, wizardGoal.id))).toBeNull()
})
