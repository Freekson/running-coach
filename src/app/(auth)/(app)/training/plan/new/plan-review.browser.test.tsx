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
        {...props}
      />,
    ),
  )
}
it('shows a compact overview, structured phases and a direct link to the shared calendar', async () => {
  await render()
  const overview = host.querySelector('[aria-labelledby="plan-overview-heading"]')!
  expect(overview.textContent).toContain(wizardGoal.name)
  expect(overview.textContent).toContain('1 session in this window')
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

    'Load warnings and review',
    'Notes from imported response',
  ])
    expect(host.textContent).not.toContain(raw)
})
it('shows a fitness plan as ongoing rather than a fixed horizon', async () => {
  await render({ goalName: 'Running fitness', ongoing: true })
  const overview = host.querySelector('[aria-labelledby="plan-overview-heading"]')!
  expect(overview.textContent).toContain('Running fitness')
  expect(overview.textContent).toContain('Plan durationOngoing')
  expect(overview.textContent).not.toContain('Estimated horizon')
})
it('does not display retired activity comparisons and shows an uncheckable time limit', async () => {
  const preview = structuredClone(wizardPreview.preview)
  preview.warnings.push(
    ...(
      [
        'frequency_jump',
        'distance_jump',
        'duration_jump',
        'long_distance',
        'long_duration',
        'dense_intervals',
        'interval_spacing',
        'limited_history',
        'recorded_break',
        'limited_intensity_evidence',
        'interval_evidence_limited',
        'pace_comparability',
      ] as const
    ).map((code, i) => ({
      ...preview.warnings[0],
      id: `retired-${i}`,
      code,
      message: 'Retired heuristic message',
    })),
  )
  await render({ preview, measurementSystem: 'IMPERIAL' })
  const concerns = host.querySelector('[aria-labelledby="plan-concerns-heading"]')!
  expect(concerns.querySelectorAll('h3')).toHaveLength(1)
  expect(concerns.textContent).toContain('Check session duration')
  expect(concerns.textContent).toContain('Session limit:')
  expect(host.textContent).not.toContain('More running days')
  expect(host.textContent).not.toContain('A larger weekly workload')
  expect(host.textContent).not.toContain('Retired heuristic message')
  expect(host.textContent).not.toContain('Additional training notes')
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
it('does not reinterpret the first workout as a separate assessment', async () => {
  const preview = structuredClone(wizardPreview.preview)
  const before = structuredClone(preview)
  await render({ preview })
  expect(host.textContent).not.toContain('Start with an easy assessment')
  expect(preview).toEqual(before)
})
it('does not suggest assessment when evidence is adequate', async () => {
  await render()
  expect(host.textContent).not.toContain('Start with an easy assessment')
})
it('does not show legacy notes from an imported response', async () => {
  const preview = structuredClone(wizardPreview.preview)
  preview.response.warnings = ['Legacy imported note']
  await render({ preview })
  expect(host.textContent).not.toContain('Notes from ChatGPT')
  expect(host.textContent).not.toContain('Additional training notes')
  expect(host.textContent).not.toContain('Legacy imported note')
})

it('shows added and removed workouts in a single-panel dialog', async () => {
  const before = structuredClone(refreshPreview.preview)
  const changes = before.refresh!.changes
  await render({ preview: refreshPreview.preview })
  expect(host.textContent).toContain('Changes to your current plan')
  expect(host.textContent).toContain('1 added · 1 removed · 1 unchanged')
  expect(host.textContent).toContain('Unchanged workouts are not shown here.')
  expect(
    [...host.querySelectorAll('details')].some((el) =>
      el.querySelector('summary')?.textContent?.startsWith('Canceled:'),
    ),
  ).toBe(false)
  expect(host.textContent).not.toContain('Before')
  for (const [label, workout] of [
    ['Removed', changes.find((change) => change.kind === 'canceled')!.before!],
    ['Added', changes.find((change) => change.kind === 'created')!.after],
  ] as const) {
    const row = [...host.querySelectorAll('button')].find((el) =>
      el.textContent?.startsWith(label),
    )!
    await act(async () => row.click())
    const dialog = host.querySelector('dialog[open]')!
    expect(dialog.textContent).not.toContain('Proposed')
    expect(dialog.querySelector('h2')?.textContent).toMatch(new RegExp(`^${label} · `))
    expect([...dialog.querySelectorAll('h3')].map((heading) => heading.textContent)).toEqual([
      workout.definition.name,
    ])
    expect(dialog.textContent).not.toContain('Scheduled')
    const close = dialog.querySelector<HTMLButtonElement>('[aria-label="Close dialog"]')!
    await act(async () => close.click())
  }
  expect(refreshPreview.preview).toEqual(before)
})
