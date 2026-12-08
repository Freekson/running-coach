// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SkeletonFields, SkeletonRegion } from '.'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('announces a busy region once and keeps decorative fields out of the tab order', () => {
  act(() =>
    root.render(
      <SkeletonRegion label="Loading profile">
        <SkeletonFields />
      </SkeletonRegion>,
    ),
  )
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
  expect(
    [...host.querySelectorAll('[role="status"]')].filter((status) => status.textContent),
  ).toHaveLength(1)
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading profile')
  expect(host.querySelector('[role="status"]')?.closest('[aria-busy="true"]')).toBeNull()
  expect(host.querySelector('[role="region"][aria-busy="true"]')?.getAttribute('aria-label')).toBe(
    'Loading profile',
  )
  expect(host.querySelector('button, input, a, [tabindex]')).toBeNull()
  expect(host.querySelectorAll('span[aria-hidden="true"]')).toHaveLength(8)
})
it('offers a keyboard-accessible recovery after a stalled read and clears it when content arrives', () => {
  act(() =>
    root.render(
      <SkeletonRegion label="Loading profile">
        <SkeletonFields />
      </SkeletonRegion>,
    ),
  )
  const recoveryStatus = host.querySelectorAll('[role="status"]')[1]
  expect(recoveryStatus.textContent).toBe('')
  act(() => vi.advanceTimersByTime(30_000))
  expect(host.querySelectorAll('[role="status"]')[1]).toBe(recoveryStatus)
  expect(recoveryStatus.textContent).toContain('This is taking longer than expected')
  const retry = host.querySelector('button')!
  expect(retry.textContent).toBe('Reload page')
  expect(retry.closest('[aria-hidden="true"]')).toBeNull()
  expect(retry.closest('[aria-busy="true"]')).toBeNull()
  for (const status of host.querySelectorAll('[role="status"]')) {
    expect(status.closest('[aria-busy="true"], [aria-hidden="true"]')).toBeNull()
  }
  retry.focus()
  expect(document.activeElement).toBe(retry)
  act(() => root.render(<p>No measurements yet.</p>))
  expect(host.querySelector('[aria-busy], button')).toBeNull()
  act(() => vi.runOnlyPendingTimers())
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps nested decorative layouts free of recovery controls', () => {
  act(() =>
    root.render(
      <SkeletonRegion label="Loading nested schedule" showRecovery={false}>
        <SkeletonFields />
      </SkeletonRegion>,
    ),
  )
  act(() => vi.advanceTimersByTime(30_000))
  expect(host.querySelector('button')).toBeNull()
  expect(host.querySelector('[role="status"]')?.closest('[aria-busy="true"]')).toBeNull()
})
