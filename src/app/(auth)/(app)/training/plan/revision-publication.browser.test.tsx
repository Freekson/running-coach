// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RevisionPublication, type PublicationActions } from './revision-publication'
import { publicationPreviewFixture as preview } from './revision-publication.fixtures'
import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import type { PublicationSummary } from '@/lib/workout-publication'

const notify = vi.hoisted(() => vi.fn())
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}

let host: HTMLDivElement, root: Root, actions: PublicationActions

function receiptFor(
  workoutId: string,
  operation: PublicationSummary['operation'],
): PublicationSummary {
  return {
    id: `receipt-${workoutId}`,
    localWorkoutId: workoutId,
    approvedRevisionId: preview.revisionId,
    publishRevision: 2,
    operation,
    status: 'SUCCESS',
    remoteEventId: 1,
    attemptCount: 1,
    errorCode: null,
    publishedAt: null,
    garminConnect: 'UNVERIFIED',
    watch: 'UNVERIFIED',
  }
}

beforeEach(() => {
  notify.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  actions = {
    onPreview: vi.fn().mockResolvedValue({ success: true, value: preview }),
    onSend: vi.fn().mockImplementation(async ({ workoutId }) => {
      const change = preview.changes.find((entry) => entry.workoutId === workoutId)!
      return { success: true, value: receiptFor(workoutId, change.operation) }
    }),
  }
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const button = (text: string) =>
  [...host.querySelectorAll('button')].find((element) => element.textContent?.trim() === text)!
const click = async (element: HTMLElement) => {
  await act(async () => element.click())
}
async function render() {
  await act(async () =>
    root.render(
      <RevisionPublication {...actions} planId={preview.planId} revisionId={preview.revisionId} />,
    ),
  )
}
async function openReview() {
  await render()
  await click(button('Review & publish'))
}

it('uses a singular publish label for an assessment and keeps the plan label plural', async () => {
  const initialPreview = {
    ...preview,
    workouts: [{ ...preview.workouts[0], status: null, cancelled: false, unavailableReason: null }],
    changes: [{ ...preview.changes[0], status: null, operation: 'CREATE' as const }],
  }
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={initialPreview}
        assessment
      />,
    ),
  )
  expect(button('Publish workout')).toBeDefined()
  expect(button('Publish workouts')).toBeUndefined()
  expect(actions.onSend).not.toHaveBeenCalled()
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={initialPreview}
      />,
    ),
  )
  expect(button('Publish workouts')).toBeDefined()
  expect(host.querySelector('[role="status"].badge')?.textContent).toBe('Not published')
})

it('does not show a successful cancellation as a published workout', async () => {
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={{
          ...preview,
          changes: [],
          workouts: [
            {
              ...preview.workouts[0],
              status: 'SUCCESS',
              operation: 'CANCEL',
              cancelled: false,
              fromEarlierRevision: false,
              unavailableReason: null,
            },
          ],
        }}
      />,
    ),
  )
  expect(host.textContent).toContain('Not published')
  expect(host.textContent).not.toContain('Published to Intervals.icu')
})

it('prepares the assessment date before a concise review and publishes only after confirmation', async () => {
  const beforeReview = vi.fn().mockResolvedValue({ success: true })
  const change = {
    ...preview.changes[0],
    operation: 'CREATE' as const,
    after: {
      ...preview.changes[0].after,
      scheduledDate: '2026-12-16',
      definition: {
        ...preview.changes[0].after.definition,
        name: 'Optional easy running assessment',
      },
    },
  }
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: { ...preview, changes: [change], workouts: [] },
  })
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        assessment
        beforeReview={beforeReview}
      />,
    ),
  )
  await click(button('Review & publish'))
  expect(beforeReview).toHaveBeenCalledOnce()
  expect(vi.mocked(actions.onPreview).mock.invocationCallOrder[0]).toBeLessThan(
    beforeReview.mock.invocationCallOrder[0],
  )
  expect(beforeReview).toHaveBeenCalledWith({ recoveryOnly: false })
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Easy running assessment')
  expect(dialog.textContent).not.toContain('Optional easy')
  expect(dialog.textContent).not.toContain('Compared with saved publication records')
  expect(button('Publish assessment')).toBeDefined()
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('keeps the assessment review closed if saving its date fails', async () => {
  const beforeReview = vi
    .fn()
    .mockResolvedValue({ success: false, error: 'Refresh and try again.' })
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        assessment
        beforeReview={beforeReview}
      />,
    ),
  )
  await click(button('Review & publish'))
  expect(host.textContent).toContain('Refresh and try again.')
  expect(actions.onPreview).toHaveBeenCalledOnce()
  expect(actions.onSend).not.toHaveBeenCalled()
  expect(host.querySelector('dialog[open]')).toBeNull()
})

it('offers an actionable date change when an assessment cannot be published in the past', async () => {
  const onChooseDate = vi.fn()
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [],
      workouts: [{ ...preview.workouts[0], unavailableReason: 'PAST' }],
    },
  })
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        assessment
        onChooseDate={onChooseDate}
      />,
    ),
  )
  await click(button('Review & publish'))
  expect(host.textContent).toContain('Choose today or a later date')
  expect(host.textContent).not.toContain('Unavailable workouts')
  await click(button('Change date'))
  expect(onChooseDate).toHaveBeenCalledOnce()
})

it('loads one counted batch review and sends every reviewed change after one confirmation', async () => {
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: preview })
    .mockResolvedValue({ success: true, value: { ...preview, changes: [] } })
  await render()
  expect(actions.onPreview).not.toHaveBeenCalled()
  expect(actions.onSend).not.toHaveBeenCalled()
  expect(host.textContent).not.toContain('Saved publication status')

  await click(button('Review & publish'))
  expect(actions.onPreview).toHaveBeenCalledExactlyOnceWith({
    planId: preview.planId,
    expectedRevisionId: preview.revisionId,
  })
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Publish to Intervals.icu')
  expect(host.textContent).toContain('1 to add · 1 to reschedule · 1 to remove')
  expect(host.textContent).not.toContain('Before:')
  expect(host.textContent).not.toContain('Review workout steps')
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
  expect(button('Publish 3 changes').disabled).toBe(false)

  await click(button('Publish 3 changes'))
  expect(actions.onSend).toHaveBeenCalledTimes(3)
  expect(vi.mocked(actions.onSend).mock.calls.map(([input]) => input.reviewToken)).toEqual(
    preview.changes.map((change) => change.reviewToken),
  )
  expect(vi.mocked(actions.onSend).mock.calls.every(([input]) => input.confirm)).toBe(true)
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(host.textContent).not.toContain('Recent Intervals.icu results')
  expect(notify).toHaveBeenCalledWith(
    'success',
    'Changes saved to Intervals.icu.',
    'workout-publication',
  )
  expect(host.textContent).not.toContain('watch delivery unverified')
})

it.each(['CREATE', 'CANCEL', 'RESCHEDULE'] as const)(
  'sends only the selected %s workout and leaves the remaining changes available',
  async (operation) => {
    const change = preview.changes.find((entry) => entry.operation === operation)!
    const remaining = preview.changes.filter((entry) => entry.workoutId !== change.workoutId)
    vi.mocked(actions.onPreview).mockResolvedValueOnce({ success: true, value: preview })
    vi.mocked(actions.onPreview).mockResolvedValueOnce({
      success: true,
      value: { ...preview, changes: remaining },
    })
    await openReview()
    const dialog = host.querySelector('dialog[open]')!
    const group = { CREATE: 'Additions', CANCEL: 'Removals', RESCHEDULE: 'Date changes' }[operation]
    const row = dialog.querySelector(`[aria-label="${group}"] li`)!
    expect(actions.onSend).not.toHaveBeenCalled()
    await click(row.querySelector('button')!)

    expect(actions.onSend).toHaveBeenCalledExactlyOnceWith({
      planId: preview.planId,
      expectedRevisionId: preview.revisionId,
      workoutId: change.workoutId,
      reviewToken: change.reviewToken,
      confirm: true,
    })
    expect(actions.onPreview).toHaveBeenCalledTimes(2)
    expect(dialog.hasAttribute('open')).toBe(true)
    expect(button('Publish 2 changes')).toBeDefined()
    expect(dialog.textContent).toContain(
      operation === 'CANCEL'
        ? 'Workout removed from Intervals.icu.'
        : 'Workout published to Intervals.icu.',
    )
    expect(row.isConnected).toBe(false)
  },
)

it('reviews six new workouts in one confirmation without workout step renderers', async () => {
  const changes = Array.from({ length: 6 }, (_, index) => ({
    ...preview.changes[0],
    workoutId: `workout-${index}`,
    reviewToken: String(index).repeat(64),
    operation: 'CREATE' as const,
  }))
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes } })
    .mockResolvedValue({ success: true, value: { ...preview, changes: [] } })
  actions.onSend = vi.fn().mockImplementation(async ({ workoutId }) => ({
    success: true,
    value: receiptFor(workoutId, 'CREATE'),
  }))
  await openReview()
  expect(host.textContent).toContain('6 to add')
  expect(host.textContent).not.toContain('Review workout steps')
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
  expect(actions.onSend).not.toHaveBeenCalled()
  await click(button('Publish 6 changes'))
  expect(actions.onSend).toHaveBeenCalledTimes(6)
})

it('stops the batch on an uncertain receipt and asks to check it before sending more', async () => {
  const uncertain = {
    ...preview.changes[0],
    status: 'FAILED' as const,
    recovery: { publicationId: 'receipt', publishRevision: 1 },
  }
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: preview })
    .mockResolvedValue({
      success: true,
      value: { ...preview, changes: [uncertain, preview.changes[1]] },
    })
  actions.onSend = vi.fn().mockResolvedValue({
    success: true,
    value: { ...receiptFor(uncertain.workoutId, uncertain.operation), status: 'FAILED' },
  })
  await openReview()
  await click(button('Publish 3 changes'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(button('Check publication status')).toBeDefined()
})

it('hides the publication button when the initial preview has no pending changes', async () => {
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={{ ...preview, changes: [] }}
      />,
    ),
  )
  expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull()
  expect(actions.onPreview).not.toHaveBeenCalled()
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('does not open an empty review if changes were cleared after the page loaded', async () => {
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [],
      workouts: [{ ...preview.workouts[0], status: 'FAILED', errorCode: null }],
    },
  })
  await openReview()
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull()
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('shows a contextual connection link when disconnected without previewing or sending', async () => {
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={{
          ...preview,
          workouts: preview.workouts.map((workout) => ({ ...workout, status: null })),
          changes: preview.changes.filter((change) => change.operation === 'CREATE'),
        }}
        disconnected
      />,
    ),
  )
  expect(host.textContent).toContain('Not published')
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/settings#connections-heading')
  expect(actions.onPreview).not.toHaveBeenCalled()
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('offers retry for failed receipts and keeps the review explicit', async () => {
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={{
          ...preview,
          workouts: preview.workouts.map((workout) => ({ ...workout, status: 'FAILED' })),
          changes: preview.changes.map((change) => ({ ...change, status: 'FAILED' })),
        }}
      />,
    ),
  )
  expect(host.textContent).toContain('Retry needed')
  await click(button('Retry failed'))
  expect(actions.onSend).not.toHaveBeenCalled()
  expect(host.querySelector('dialog[open]')).not.toBeNull()
})

it('checks later recoveries even if the first remains uncertain and allows a separate review of other changes', async () => {
  const recoveries = preview.changes.slice(0, 2).map((change, index) => ({
    ...change,
    status: 'FAILED' as const,
    recovery: { publicationId: `receipt-${index}`, publishRevision: 1 },
  }))
  const otherChange = preview.changes[2]
  const next = { ...preview, changes: [recoveries[0], otherChange] }
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({
      success: true,
      value: { ...preview, changes: [...recoveries, otherChange] },
    })
    .mockResolvedValue({ success: true, value: next })
  actions.onSend = vi.fn().mockImplementation(async ({ workoutId }) => ({
    success: true,
    value: {
      ...receiptFor(workoutId, 'UPDATE'),
      status: workoutId === recoveries[0].workoutId ? 'FAILED' : 'SUCCESS',
    },
  }))
  await openReview()
  await click(button('Check publication status'))
  expect(actions.onSend).toHaveBeenCalledTimes(2)
  expect(host.textContent).toContain('Some publication checks need attention')
  expect(actions.onSend).not.toHaveBeenCalledWith(
    expect.objectContaining({ workoutId: otherChange.workoutId }),
  )
  await click(button('Publish 1 other change'))
  expect(actions.onSend).toHaveBeenCalledTimes(3)
})

it('warns when the last confirmed baseline is unknown', async () => {
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [
        {
          ...preview.changes[1],
          operation: 'UPDATE',
          before: null,
          baselineStatus: 'unknown',
          recovery: undefined,
        },
      ],
    },
  })
  await openReview()
  expect(host.textContent).toContain('Previously published workout is unknown')
})

it('reports an actionable failed cancellation but does not offer retry for a protected failure', async () => {
  const canceled = {
    ...preview.changes[0],
    operation: 'CANCEL' as const,
    status: 'FAILED' as const,
  }
  await act(async () =>
    root.render(
      <RevisionPublication
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={{
          ...preview,
          changes: [canceled],
          workouts: [{ ...preview.workouts[0], cancelled: true, status: 'FAILED' }],
        }}
      />,
    ),
  )
  expect(host.textContent).toContain('Retry needed')
  await act(async () =>
    root.render(
      <RevisionPublication
        key="protected"
        {...actions}
        planId={preview.planId}
        revisionId={preview.revisionId}
        initialPreview={{
          ...preview,
          changes: [],
          workouts: [{ ...preview.workouts[0], status: 'FAILED', unavailableReason: 'PAST' }],
        }}
      />,
    ),
  )
  expect(host.textContent).not.toContain('Retry needed')
})

it('identifies a repeat-count-only change as a duration change', async () => {
  const original = preview.changes[1]
  const step = {
    type: 'step' as const,
    termination: { type: 'time' as const, durationSeconds: 60 },
    target: { type: 'free' as const },
  }
  const before = {
    ...original.after,
    definition: {
      ...original.after.definition,
      steps: [{ type: 'repeat' as const, count: 4, steps: [step] }],
    },
  }
  const after = {
    ...original.after,
    definition: {
      ...original.after.definition,
      steps: [{ type: 'repeat' as const, count: 12, steps: [step] }],
    },
  }
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: { ...preview, changes: [{ ...original, operation: 'UPDATE', before, after }] },
  })
  await openReview()
  expect(host.textContent).toContain('Duration or distance changed')
})

it('keeps the review focused on publishable changes', async () => {
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...preview,
      workouts: [
        ...preview.workouts,
        {
          ...preview.workouts[0],
          workoutId: 'completed-workout',
          name: 'Completed easy run',
          unavailableReason: 'COMPLETED',
        },
      ],
    },
  })
  await openReview()
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).not.toContain('excluded from this publish')
  expect(dialog.textContent).not.toContain('Completed easy run')
  expect(dialog.textContent).not.toContain('View saved schedule')
  expect(button('Publish 3 changes').disabled).toBe(false)
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('offers a check for an unknown publication without rendering technical diagnostics', async () => {
  const change = preview.changes[1]
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [
        {
          ...change,
          baselineStatus: 'unknown',
          before: null,
          remoteStateUncertain: true,
          recovery: { publicationId: 'receipt', publishRevision: 2 },
        },
      ],
    },
  })
  await openReview()
  expect(host.textContent).toContain('Publication status needs checking')
  expect(host.textContent).not.toContain('previous confirmed schedule is unknown')
  expect(button('Check publication status').disabled).toBe(false)
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('summarizes changed fields without duplicating workout steps', async () => {
  const original = preview.changes[1]
  const change: RevisionPublicationPreview['changes'][number] = {
    ...original,
    kind: 'changed',
    operation: 'UPDATE',
    before: { ...original.after, definition: { ...original.after.definition, sport: 'RUNNING' } },
    after: { ...original.after, definition: { ...original.after.definition, sport: 'CYCLING' } },
  }
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: { ...preview, changes: [change] },
  })
  await openReview()
  expect(host.textContent).not.toContain('Before:')
  expect(host.textContent).toContain('running')
  expect(host.textContent).toContain('cycling')
  expect(host.textContent).not.toContain('Review workout steps')
  expect(host.textContent).toContain('Sport changed')
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('identifies target and duration changes without displaying the step tree', async () => {
  const original = preview.changes[1]
  const change: RevisionPublicationPreview['changes'][number] = {
    ...original,
    operation: 'UPDATE',
    before: {
      ...original.after,
      definition: {
        ...original.after.definition,
        steps: [
          {
            type: 'step',
            termination: { type: 'time', durationSeconds: 600 },
            target: { type: 'free' },
          },
        ],
      },
    },
    after: {
      ...original.after,
      definition: {
        ...original.after.definition,
        steps: [
          {
            type: 'step',
            termination: { type: 'time', durationSeconds: 1200 },
            target: { type: 'pace', minSecondsPerKm: 300, maxSecondsPerKm: 360 },
          },
        ],
      },
    },
  }
  actions.onPreview = vi
    .fn()
    .mockResolvedValue({ success: true, value: { ...preview, changes: [change] } })
  await openReview()
  expect(host.textContent).toContain('Duration or distance changed')
  expect(host.textContent).toContain('Targets changed')
  expect(host.textContent).not.toContain('Review workout steps')
})

it('stops after a conflict and refreshes the batch before another confirmation', async () => {
  actions.onSend = vi
    .fn()
    .mockResolvedValue({ success: false, error: 'Plan changed. Reload saved revisions.' })
  await openReview()
  await click(button('Publish 3 changes'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(actions.onPreview).toHaveBeenCalledTimes(2)
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Plan changed')
  expect(button('Publish 3 changes')).toBeDefined()
})

it('reconciles recovery first, then requires a separate confirmation for remaining changes', async () => {
  const change = preview.changes[0]
  const recoveryChange = {
    ...change,
    status: 'FAILED' as const,
    recovery: { publicationId: 'receipt', publishRevision: 1 },
  }
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [recoveryChange] } })
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [change] } })
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [] } })
  await openReview()
  expect(button('Check publication status')).toBeDefined()
  await click(button('Check publication status'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('Review and confirm the remaining changes separately')
  expect(button('Publish 1 change')).toBeDefined()
  await click(button('Publish 1 change'))
  expect(actions.onSend).toHaveBeenCalledTimes(2)
})

it('allows recovery alone for protected workouts and does not queue their prescription', async () => {
  const change = preview.changes[0]
  const recoveryOnly = {
    ...change,
    status: 'FAILED' as const,
    recoveryOnly: true as const,
    recovery: { publicationId: 'receipt', publishRevision: 1 },
  }
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [recoveryOnly] } })
    .mockResolvedValue({ success: true, value: { ...preview, changes: [] } })
  actions.onSend = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...receiptFor(change.workoutId, change.operation),
      status: 'FAILED',
      errorCode: 'OBSOLETE_INTENT',
    },
  })
  await openReview()
  expect(host.textContent).toContain('Publication status needs checking')
  await click(button('Check publication status'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(button('Check publication status')).toBeUndefined()
  expect(host.textContent).toContain('protected workout was not sent again')
})

const paceConsent = {
  token: 'a'.repeat(64),
  expiresAt: 1900000000000,
  fields: ['threshold_pace' as const],
}

async function openPaceConfirmation(scope: 'batch' | 'workout' = 'batch') {
  const change = preview.changes.find((entry) => entry.operation === 'CREATE')!
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [change] } })
    .mockResolvedValueOnce({
      success: true,
      value: { ...preview, changes: [{ ...change, reviewToken: 'b'.repeat(64) }] },
    })
    .mockResolvedValue({ success: true, value: { ...preview, changes: [] } })
  actions.onSend = vi
    .fn()
    .mockResolvedValueOnce({
      success: false,
      error: 'Confirm missing settings',
      paceConfirmation: paceConsent,
    })
    .mockResolvedValue({
      success: true,
      value: receiptFor(change.workoutId, change.operation),
    })
  await openReview()
  if (scope === 'workout') await click(button('Publish'))
  else await click(button('Publish 1 change'))
  return change
}

it.each(['batch', 'workout'] as const)(
  'requires separate pace consent and a refreshed review token for a %s publish',
  async (scope) => {
    const change = await openPaceConfirmation(scope)
    const paceDialog = host.querySelector('dialog[open]')!
    expect(paceDialog.textContent).toContain('5:00 /km')
    expect(paceDialog.textContent).toContain('affect pace zones and load estimates')
    expect(paceDialog.textContent).toContain('Missing fields: Run threshold pace')
    expect(actions.onSend).toHaveBeenCalledTimes(1)
    expect(vi.mocked(actions.onSend).mock.calls[0][0]).not.toHaveProperty('paceConsent')
    await click(button('Allow changes and publish'))
    expect(actions.onSend).toHaveBeenCalledTimes(2)
    expect(vi.mocked(actions.onSend).mock.calls[1][0]).toMatchObject({
      workoutId: change.workoutId,
      reviewToken: 'b'.repeat(64),
      paceConsent,
    })
    expect(host.querySelector('dialog[open]')).toBeNull()
    expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull()
  },
)

it.each(['batch', 'workout', 'pace consent'] as const)(
  'keeps the %s dialog locked until the send and its status check finish',
  async (scope) => {
    const change = preview.changes.find((entry) => entry.operation === 'CREATE')!
    if (scope === 'pace consent') {
      await openPaceConfirmation()
    } else {
      vi.mocked(actions.onPreview).mockResolvedValueOnce({
        success: true,
        value: { ...preview, changes: [change] },
      })
      await openReview()
    }
    let finishSend!: () => void
    const send = new Promise<void>((resolve) => (finishSend = resolve))
    let finishCheck!: () => void
    const check = new Promise<void>((resolve) => (finishCheck = resolve))
    vi.mocked(actions.onSend).mockImplementationOnce(async () => {
      await send
      return { success: true, value: receiptFor(change.workoutId, change.operation) }
    })
    vi.mocked(actions.onPreview).mockImplementationOnce(async () => {
      await check
      return { success: true, value: { ...preview, changes: [] } }
    })
    const dialog = host.querySelector('dialog[open]')!
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 300, 200))
    const publishLabel = {
      batch: 'Publish 1 change',
      workout: 'Publish',
      'pace consent': 'Allow changes and publish',
    }[scope]
    await click(button(publishLabel))

    for (const finish of [finishSend, finishCheck]) {
      const cancel = [...dialog.querySelectorAll('button')].find(
        (element) => element.textContent?.trim() === 'Cancel',
      )!
      const close = dialog.querySelector<HTMLButtonElement>('[aria-label="Close dialog"]')!
      expect(cancel.disabled).toBe(true)
      expect(close.disabled).toBe(true)
      expect(dialog.getAttribute('aria-busy')).toBe('true')
      await act(async () => {
        cancel.click()
        close.click()
        dialog.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }))
        for (const type of ['pointerdown', 'pointerup']) {
          dialog.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 50, clientY: 50 }))
        }
      })
      expect(host.querySelector('dialog[open]')).toBe(dialog)
      await act(async () => finish())
    }

    expect(host.querySelector('dialog[open]')).toBeNull()
    expect(notify).toHaveBeenCalledWith(
      'success',
      'Changes saved to Intervals.icu.',
      'workout-publication',
    )
  },
)

it('declining pace consent sends no additional request and restores the reviewed batch', async () => {
  await openPaceConfirmation()
  const paceDialog = host.querySelector('dialog[open]')!
  const cancel = [...paceDialog.querySelectorAll('button')].find(
    (element) => element.textContent?.trim() === 'Cancel',
  )!
  await click(cancel)
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Publish to Intervals.icu')
  expect(button('Publish 1 change')).toBeDefined()
})
