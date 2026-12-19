// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AssessmentSettings, AssessmentStart } from './assessment-start'

it('keeps both choices labeled and submits the selected values in the form', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(<AssessmentStart goalId="goal" draftId="draft" onStart={vi.fn()} />),
    )
    const form = host.querySelector('form')!
    expect(Object.fromEntries(new FormData(form))).toMatchObject({
      goalId: 'goal',
      draftId: 'draft',
      continuousRunning: 'unsure',
      maxSessionMinutes: '20',
    })
    const running = host.querySelector<HTMLButtonElement>('#continuous-running')!
    expect(running.getAttribute('aria-labelledby')).toContain('continuous-running-label')
    await act(async () => running.click())
    const no = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent === 'No',
    )!
    await act(async () => no.click())
    const time = host.querySelector<HTMLButtonElement>('#assessment-time-cap')!
    await act(async () => time.click())
    const ten = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent === '10 minutes',
    )!
    await act(async () => ten.click())
    expect(Object.fromEntries(new FormData(form))).toMatchObject({
      continuousRunning: 'no',
      maxSessionMinutes: '10',
    })
    expect(
      [...host.querySelectorAll('button[type="submit"]')].map((button) => button.textContent),
    ).toEqual(['Start with assessment'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('allows changing a pending assessment without creating another session', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(
        <AssessmentSettings
          goalId="goal"
          assessmentId="assessment"
          expectedUpdatedAt="2026-12-15T00:00:00.000Z"
          continuousRunning="unsure"
          maxSessionMinutes={20}
          onSave={vi.fn()}
        />,
      ),
    )
    const running = host.querySelector<HTMLButtonElement>('#adjust-continuous-running')!
    await act(async () => running.click())
    const no = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent === 'No',
    )!
    await act(async () => no.click())
    const time = host.querySelector<HTMLButtonElement>('#adjust-assessment-time')!
    await act(async () => time.click())
    const ten = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent === '10 minutes',
    )!
    await act(async () => ten.click())
    expect(Object.fromEntries(new FormData(host.querySelector('form')!))).toMatchObject({
      assessmentId: 'assessment',
      continuousRunning: 'no',
      maxSessionMinutes: '10',
    })
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('asks for a new date before changing a missed assessment', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(
        <AssessmentSettings
          goalId="goal"
          assessmentId="assessment"
          expectedUpdatedAt="2026-12-15T00:00:00.000Z"
          continuousRunning="unsure"
          maxSessionMinutes={20}
          datePassed
          onSave={vi.fn()}
        />,
      ),
    )
    expect(host.textContent).toContain('Save a new assessment date before adjusting the session.')
    expect(host.querySelector('form')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
