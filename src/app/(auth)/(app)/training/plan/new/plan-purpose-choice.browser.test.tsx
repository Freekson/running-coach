// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { PlanPurposeChoice } from './plan-purpose-choice'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

it('offers both plan purposes using accessible buttons', async () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const onChoose = vi.fn()
  try {
    await act(async () => root.render(<PlanPurposeChoice onChoose={onChoose} />))
    const buttons = [...host.querySelectorAll('button')]
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Improve running fitness',
      'Train for a goal',
    ])
    await act(async () => buttons[0].click())
    await act(async () => buttons[1].click())
    expect(onChoose.mock.calls).toEqual([['RUNNING_FITNESS'], ['GOAL']])
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
