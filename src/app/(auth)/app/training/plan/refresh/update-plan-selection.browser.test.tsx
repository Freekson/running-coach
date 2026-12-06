// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UpdatePlanSelection } from './update-plan-selection'
import { refreshChoice } from './plan-refresh.fixtures'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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
it('uses one plan selector and version summary with explicit update and history actions', async () => {
  await act(async () => root.render(<UpdatePlanSelection plans={[refreshChoice]} />))
  expect(host.querySelector('h1')?.textContent).toBe('Update training plan')
  expect(host.querySelector('[aria-disabled="true"]')?.textContent).toBe('Update plan')
  await act(async () => host.querySelector<HTMLButtonElement>('#plan-to-update')!.click())
  const options = host.querySelectorAll<HTMLButtonElement>('[role="option"]')
  await act(async () => options[1].click())
  expect(host.textContent).toContain('Version 1')
  expect(host.querySelector('a[href*="?planId="]')?.getAttribute('href')).toBe(
    `/app/training/plan/refresh?planId=${refreshChoice.id}`,
  )
  expect(
    [...host.querySelectorAll('a')]
      .find((link) => link.textContent === 'View plan history')
      ?.getAttribute('href'),
  ).toBe(`/app/training/plan/${refreshChoice.id}`)
  expect(host.textContent).not.toContain(refreshChoice.id)
  expect(host.textContent).not.toContain('Current revision')
})
it('preserves Plans navigation and provides safe empty, error and missing-plan states', async () => {
  for (const [plans, unavailable, message] of [
    [[], false, 'No approved plans yet'],
    [undefined, false, 'Plans unavailable'],
    [[refreshChoice], true, 'selected plan is unavailable'],
  ] as const) {
    await act(async () =>
      root.render(
        <UpdatePlanSelection
          key={message}
          plans={plans ? [...plans] : undefined}
          unavailable={unavailable}
        />,
      ),
    )
    expect(host.textContent).toContain(message)
    expect(host.querySelector('a[href="/app/plans"]')).not.toBeNull()
  }
})
