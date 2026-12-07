// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TrainingPhases } from './training-phases'
import { trainingPhasesFixture } from './training-phases.fixtures'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
vi.mock('@/lib/use-browser-locale', () => ({ useBrowserLocale: () => 'en-GB' }))
let host: HTMLDivElement, root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
async function render(today?: string) {
  await act(async () =>
    root.render(
      <TrainingPhases phases={trainingPhasesFixture} today={today} headingId="test-phases" />,
    ),
  )
}

it.each(['2026-12-07', '2027-01-03', '2027-01-04'])(
  'highlights and initially expands only the dated current phase on %s',
  async (today) => {
    await render(today)
    expect(host.textContent).toContain('5 phases')
    expect(
      [...host.querySelectorAll('span')].filter((span) => span.textContent === 'Current'),
    ).toHaveLength(1)
    expect(host.querySelectorAll('details[open]')).toHaveLength(1)
    const expected = today === '2027-01-04' ? 'Aerobic foundation' : 'Assessment and gradual return'
    expect(host.querySelector('details[open] summary')?.textContent).toContain(expected)
    expect(host.querySelector('ol')?.getAttribute('aria-labelledby')).toBe('test-phases')
    expect(host.textContent).not.toContain('2026-12-07')
  },
)
it.each([undefined, '2026-12-06', '2027-04-12'])(
  'does not invent a current phase for read-only or out-of-range dates (%s)',
  async (today) => {
    await render(today)
    expect(host.textContent).not.toContain('Current')
    expect(host.querySelectorAll('details[open]')).toHaveLength(0)
  },
)
it('keeps every phase independently expandable', async () => {
  await render('2026-12-07')
  const next = host.querySelectorAll('summary')[1]
  await act(async () => next.click())
  expect(host.querySelectorAll('details[open]')).toHaveLength(2)
  await act(async () => next.click())
  expect(host.querySelectorAll('details[open]')).toHaveLength(1)
})
it('avoids empty disclosure controls when a phase has no notes', async () => {
  await act(async () =>
    root.render(
      <TrainingPhases
        phases={[{ ...trainingPhasesFixture[0], notes: '  ' }]}
        today="2026-12-07"
        headingId="test-phases"
      />,
    ),
  )
  expect(host.textContent).toContain('1 phase')
  expect(host.textContent).toContain('Current')
  expect(host.querySelector('summary')).toBeNull()
})
