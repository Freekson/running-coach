// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RevisionPublication, type PublicationActions } from './revision-publication'
import { publicationPreviewFixture as preview } from './revision-publication.fixtures'
import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import type { PublicationSummary } from '@/lib/workout-publication'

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
    status: 'PUBLISHED',
    remoteEventId: 1,
    attemptCount: 1,
    errorCode: null,
    publishedAt: null,
    garminConnect: 'UNVERIFIED',
    watch: 'UNVERIFIED',
  }
}

beforeEach(() => {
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
  expect(host.querySelector('dialog[open]')?.textContent).toContain('3 pending changes')
  expect(host.textContent).toContain('1 add · 1 reschedule · 1 remove')
  expect(host.textContent).toContain('Before:')
  expect(host.textContent).toContain('Proposed:')
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
  expect(button('Confirm and publish 3 changes').disabled).toBe(false)

  await click(button('Confirm and publish 3 changes'))
  expect(actions.onSend).toHaveBeenCalledTimes(3)
  expect(vi.mocked(actions.onSend).mock.calls.map(([input]) => input.reviewToken)).toEqual(
    preview.changes.map((change) => change.reviewToken),
  )
  expect(vi.mocked(actions.onSend).mock.calls.every(([input]) => input.confirm)).toBe(true)
  expect(host.textContent).toContain('Recent Intervals.icu results (3)')
  expect(host.textContent).toContain('No pending publication changes for eligible workouts.')
  expect(host.textContent).toContain('watch delivery unverified')
})

it('shows eligible empty state without rendering a saved status wall or sending', async () => {
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [],
      workouts: [{ ...preview.workouts[0], status: 'FAILED', errorCode: null }],
    },
  })
  await openReview()
  expect(host.textContent).toContain('No pending publication changes for eligible workouts.')
  expect(host.textContent).not.toContain('Saved publication status')
  expect(host.textContent).not.toContain('Approved local date:')
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('keeps the specific reason for workouts excluded from publication', async () => {
  actions.onPreview = vi.fn().mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [],
      workouts: [{ ...preview.workouts[0], unavailableReason: 'PAST' }],
    },
  })
  await openReview()
  expect(host.textContent).toContain('Unavailable workouts (1)')
  expect(host.textContent).toContain('Scheduled day has passed')
  expect(host.textContent).toContain('No pending publication changes for eligible workouts.')
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('shows the unknown baseline and recovery warning in the batch review', async () => {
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
  expect(host.textContent).toContain('previous confirmed schedule is unknown')
  expect(host.textContent).toContain('An earlier write may already have taken effect')
  expect(button('Confirm and reconcile 1 recovery check').disabled).toBe(false)
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('shows before and proposed sports with expandable workout steps', async () => {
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
  expect(host.textContent).toContain('Before:')
  expect(host.textContent).toContain('running')
  expect(host.textContent).toContain('cycling')
  expect(host.textContent).toContain('Review workout steps')
  expect(host.textContent).toContain('Proposed')
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('stops after a conflict and refreshes the batch before another confirmation', async () => {
  actions.onSend = vi
    .fn()
    .mockResolvedValue({ success: false, error: 'Plan changed. Reload saved revisions.' })
  await openReview()
  await click(button('Confirm and publish 3 changes'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(actions.onPreview).toHaveBeenCalledTimes(2)
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Plan changed')
  expect(button('Confirm and publish 3 changes')).toBeDefined()
})

it('reconciles recovery first, then requires a separate confirmation for remaining changes', async () => {
  const change = preview.changes[0]
  const recoveryChange = {
    ...change,
    status: 'UNCERTAIN' as const,
    recovery: { publicationId: 'receipt', publishRevision: 1 },
  }
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [recoveryChange] } })
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [change] } })
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [] } })
  await openReview()
  expect(button('Confirm and reconcile 1 recovery check')).toBeDefined()
  await click(button('Confirm and reconcile 1 recovery check'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('Review and confirm the remaining changes separately')
  expect(button('Confirm and publish 1 change')).toBeDefined()
  await click(button('Confirm and publish 1 change'))
  expect(actions.onSend).toHaveBeenCalledTimes(2)
})

it('allows recovery alone for protected workouts and does not queue their prescription', async () => {
  const change = preview.changes[0]
  const recoveryOnly = {
    ...change,
    status: 'UNCERTAIN' as const,
    recoveryOnly: true as const,
    recovery: { publicationId: 'receipt', publishRevision: 1 },
  }
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [recoveryOnly] } })
    .mockResolvedValue({ success: true, value: { ...preview, changes: [] } })
  actions.onSend = vi.fn().mockResolvedValue({
    success: true,
    value: { ...receiptFor(change.workoutId, change.operation), status: 'SUPERSEDED' },
  })
  await openReview()
  expect(host.textContent).toContain('this prescription will not be sent again')
  await click(button('Confirm and reconcile 1 recovery check'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(button('Confirm and reconcile 1 recovery check')).toBeUndefined()
  expect(host.textContent).toContain('protected workout was not sent again')
})

const paceConsent = {
  token: 'a'.repeat(64),
  expiresAt: 1900000000000,
  fields: ['threshold_pace' as const],
}

async function openPaceConfirmation() {
  const change = preview.changes[0]
  actions.onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [change] } })
    .mockResolvedValueOnce({
      success: true,
      value: { ...preview, changes: [{ ...change, reviewToken: 'b'.repeat(64) }] },
    })
    .mockResolvedValueOnce({ success: true, value: { ...preview, changes: [] } })
  actions.onSend = vi
    .fn()
    .mockResolvedValueOnce({
      success: false,
      error: 'Confirm missing settings',
      paceConfirmation: paceConsent,
    })
    .mockResolvedValueOnce({
      success: true,
      value: receiptFor(change.workoutId, change.operation),
    })
  await openReview()
  await click(button('Confirm and publish 1 change'))
}

it('requires separate pace consent and uses the refreshed review token only after Allow', async () => {
  await openPaceConfirmation()
  const paceDialog = host.querySelector('dialog[open]')!
  expect(paceDialog.textContent).toContain('5:00 /km')
  expect(paceDialog.textContent).toContain('affect pace zones and load estimates')
  expect(paceDialog.textContent).toContain('Missing fields: Run threshold pace')
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(vi.mocked(actions.onSend).mock.calls[0][0]).not.toHaveProperty('paceConsent')
  await click(button('Allow changes and publish'))
  expect(actions.onSend).toHaveBeenCalledTimes(2)
  expect(vi.mocked(actions.onSend).mock.calls[1][0]).toMatchObject({
    reviewToken: 'b'.repeat(64),
    paceConsent,
  })
  expect(host.textContent).toContain('No pending publication changes for eligible workouts.')
})

it('declining pace consent sends no additional request and restores the reviewed batch', async () => {
  await openPaceConfirmation()
  await click(button('Cancel'))
  expect(actions.onSend).toHaveBeenCalledTimes(1)
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Review Intervals.icu changes')
  expect(button('Confirm and publish 1 change')).toBeDefined()
})
