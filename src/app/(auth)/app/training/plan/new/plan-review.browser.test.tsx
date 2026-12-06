// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlanReview } from './plan-review'
import { wizardGoal, wizardPreview } from './plan-wizard.fixtures'
import { summarizeTrainingChecks } from './plan-review-summary'
import { refreshPreview } from '../refresh/plan-refresh.fixtures'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
vi.mock('@/lib/use-browser-locale', () => ({ useBrowserLocale: () => 'en-GB' }))
let host: HTMLDivElement, root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
async function render(props: Partial<ComponentProps<typeof PlanReview>> = {}) {
  await act(async () =>
    root.render(
      <PlanReview
        preview={wizardPreview.preview}
        timezone="UTC"
        goalName={wizardGoal.name}
        sessionsPerWeek={3}
        {...props}
      />,
    ),
  )
}
it('shows a compact overview, structured phases and a direct link to the shared calendar', async () => {
  await render()
  const overview = host.querySelector('[aria-labelledby="plan-overview-heading"]')!
  expect(overview.textContent).toContain(wizardGoal.name)
  expect(overview.textContent).toContain('3 sessions/week')
  expect(overview.textContent).not.toContain('2026-11-16')
  expect(host.querySelector('a[href="#plan-review-calendar"]')).not.toBeNull()
  expect(host.querySelector('[aria-labelledby="plan-phases-heading"] ol')).not.toBeNull()
  const strategy = [...host.querySelectorAll('details')].find(
    (el) => el.querySelector('summary')?.textContent === 'Read training strategy',
  )!
  expect(strategy.open).toBe(false)
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
  for (const raw of [
    'UTC',
    'recorded-load-v1',
    'confidence',
    'Load warnings and review',
    'Notes from imported response',
  ])
    expect(host.textContent).not.toContain(raw)
})
it('keeps informational history notes collapsed without hiding significant load concerns', async () => {
  const preview = structuredClone(wizardPreview.preview)
  preview.warnings.push(
    ...(['distance_jump', 'duration_jump'] as const).map((code, i) => ({
      ...preview.warnings[0],
      id: `significant-${i}`,
      code,
      evidence: {
        ...preview.warnings[0].evidence,
        proposed: 20000,
        observed: 10000,
        unit: 'm' as const,
      },
    })),
  )
  await render({ preview, measurementSystem: 'IMPERIAL' })
  const concerns = host.querySelector('[aria-labelledby="plan-concerns-heading"]')!
  expect(concerns.querySelectorAll('h3')).toHaveLength(1)
  expect(concerns.textContent).toContain('A larger weekly workload')
  expect(concerns.textContent).toContain('12.4 mi')
  const notes = [...host.querySelectorAll('details')].find(
    (el) => el.querySelector('summary')?.textContent === 'Additional training notes',
  )!
  expect(notes.open).toBe(false)
  expect(notes.textContent).toContain('Recent running history is limited')
})
it('never silently discards an unrecognized future validation concern', () => {
  const warning = {
    ...wizardPreview.preview.warnings[0],
    code: 'new_significant_rule',
    message: 'Review this specific workout.',
  }
  const groups = summarizeTrainingChecks([warning])
  expect(groups.concerns[0].message).toBe(warning.message)
  expect(groups.concerns[0].warnings).toEqual([warning])
})
it('opens canonical workout steps from the shared read-only calendar', async () => {
  await render()
  const session = [...host.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
    el.textContent?.includes('Synthetic easy run'),
  )!
  expect(session).toBeDefined()
  await act(async () => session.click())
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Free effort')
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Synthetic easy run')
})
it('ties the optional assessment recommendation to the first actual session without rewriting workouts', async () => {
  const preview = structuredClone(wizardPreview.preview)
  const before = structuredClone(preview)
  await render({ preview, assessmentRecommendation: 'optional_easy_session' })
  expect(host.textContent).toContain('Start with an easy assessment')
  expect(host.textContent).toContain('First session: Synthetic easy run')
  expect(host.textContent).toContain('One session does not establish precise training zones')
  expect(preview).toEqual(before)
})
it('does not suggest assessment when evidence is adequate', async () => {
  await render({ assessmentRecommendation: 'not_indicated' })
  expect(host.textContent).not.toContain('Start with an easy assessment')
})
it('retains long imported notes behind disclosure and renders untrusted text literally', async () => {
  const preview = structuredClone(wizardPreview.preview)
  preview.response.warnings = ['<script>private()</script> Long imported note']
  await render({ preview })
  const notes = [...host.querySelectorAll('details')].find(
    (el) => el.querySelector('summary')?.textContent === 'Notes from ChatGPT',
  )!
  expect(notes.open).toBe(false)
  expect(notes.textContent).toContain('<script>private()</script>')
  expect(host.querySelector('script')).toBeNull()
})

it('shows a compact proposed update and preserves the complete before/proposed comparison on request', async () => {
  const before = structuredClone(refreshPreview.preview)
  await render({ preview: refreshPreview.preview })
  expect(host.textContent).toContain('Changes to your current plan')
  expect(host.textContent).toContain('1 added · 0 updated · 1 canceled')
  const unchanged = [...host.querySelectorAll('details')].find(
    (el) => el.querySelector('summary')?.textContent === 'Unchanged sessions (1)',
  )!
  expect(unchanged.open).toBe(false)
  const canceled = [...host.querySelectorAll('details')].find((el) =>
    el.querySelector('summary')?.textContent?.startsWith('Canceled:'),
  )!
  expect(canceled.open).toBe(false)
  expect(canceled.querySelectorAll('section h3')[0]?.textContent).toBe('Before')
  expect(canceled.querySelectorAll('section h3')[1]?.textContent).toBe('Proposed')
  expect(canceled.querySelector('summary')?.textContent).not.toContain('2026-11-17')
  expect(refreshPreview.preview).toEqual(before)
})
