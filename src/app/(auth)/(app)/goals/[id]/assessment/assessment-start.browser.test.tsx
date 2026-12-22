// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AssessmentStart } from './assessment-start'

it('starts a fixed 20-minute assessment without adjustment fields', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(<AssessmentStart goalId="goal" draftId="draft" onStart={vi.fn()} />),
    )
    expect(Object.fromEntries(new FormData(host.querySelector('form')!))).toEqual({
      goalId: 'goal',
      draftId: 'draft',
    })
    expect(host.textContent).toContain('20 minutes')
    expect(host.textContent).not.toContain('Adjust assessment')
    expect(host.querySelector('[role="combobox"]')).toBeNull()
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe('Start with assessment')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
