// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { publicationPreviewFixture } from '../../../training/plan/revision-publication.fixtures'
const actions = vi.hoisted(() => ({ preview: vi.fn(), send: vi.fn() }))
vi.mock('../../../training/plan/new/actions', () => ({
  previewAssessmentPublicationAction: actions.preview,
  sendAssessmentPublicationAction: actions.send,
}))
import { AssessmentPublication } from './assessment-publication'

it('reviews the single assessment before sending it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  const change = {
    ...publicationPreviewFixture.changes[0],
    operation: 'CREATE' as const,
    before: null,
    baselineStatus: 'not_published' as const,
  }
  const preview = { ...publicationPreviewFixture, changes: [change] }
  actions.preview.mockResolvedValue({ success: true, value: preview })
  actions.send.mockResolvedValue({
    success: true,
    value: {
      id: 'receipt',
      localWorkoutId: change.workoutId,
      status: 'PUBLISHED',
      operation: 'CREATE',
      errorCode: null,
    },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<AssessmentPublication assessmentId={preview.planId} />))
    expect(actions.send).not.toHaveBeenCalled()
    const findButton = (label: string) =>
      [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!
    await act(async () => findButton('Review & publish').click())
    expect(host.textContent).toContain('1 add')
    expect(actions.send).not.toHaveBeenCalled()
    await act(async () => findButton('Confirm and publish 1 change').click())
    expect(actions.send).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
