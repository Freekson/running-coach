// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
const { refresh, move, notify } = vi.hoisted(() => ({
  refresh: vi.fn(),
  move: vi.fn(),
  notify: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('./actions', () => ({ rescheduleWorkoutAction: move }))
vi.mock('../training/use-activity-timezone', () => ({
  useActivityTimezone: () => ({ ready: true }),
}))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))
import { CalendarController } from './calendar-controller'
import { calendarFixture } from './calendar.fixtures'

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}
afterEach(async () => {
  await act(async () => root.render(null))
  vi.clearAllMocks()
})

it.each([true, false])(
  'refreshes the calendar only after a successful explicit move: %s',
  async (success) => {
    move.mockResolvedValue(
      success
        ? { success: true }
        : { success: false, code: 'unavailable', error: 'Try again shortly.' },
    )
    await act(async () => root.render(<CalendarController data={calendarFixture()} />))
    expect(move).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Move Easy run"]')!.click(),
    )
    expect(host.querySelector('#session-timezone')).toBeNull()
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('dialog footer button')]
        .find((b) => b.textContent === 'Save changes')!
        .click(),
    )
    expect(move).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledTimes(success ? 1 : 0)
    expect(host.querySelector('dialog')?.open).toBe(false)
    expect(notify).toHaveBeenCalledWith(
      success ? 'success' : 'error',
      success ? 'Session moved.' : 'Try again shortly.',
      'calendar-move',
    )
  },
)
