// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
const { refresh, move, notify, push, ready, skip } = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  ready: vi.fn(() => true),
  move: vi.fn(),
  skip: vi.fn(),
  notify: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push }) }))
vi.mock('./actions', () => ({ rescheduleWorkoutAction: move, skipWorkoutAction: skip }))
vi.mock('../training/use-activity-timezone', () => ({
  useActivityTimezone: () => ({ ready: ready() }),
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
  ready.mockReturnValue(true)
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
      host.querySelector<HTMLButtonElement>('button[aria-label="View Easy run details"]')!.click(),
    )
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

it('navigates the displayed period without moving sessions', async () => {
  await act(async () => root.render(<CalendarController data={calendarFixture()} />))
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Next week"]')!.click(),
  )
  expect(push).toHaveBeenCalledWith('/app/calendar?date=2026-11-19&view=week')
  expect(move).not.toHaveBeenCalled()
})

it('uses the month skeleton while resolving the browser timezone and restores the calendar when ready', async () => {
  ready.mockReturnValue(false)
  const data = calendarFixture('month')
  await act(async () => root.render(<CalendarController data={data} />))
  expect(host.querySelector('[data-calendar-skeleton="month"]')).not.toBeNull()
  expect(host.querySelectorAll('[data-skeleton-day]')).toHaveLength(42)
  expect(host.querySelector('article')).toBeNull()
  expect(move).not.toHaveBeenCalled()
  expect(push).not.toHaveBeenCalled()
  ready.mockReturnValue(true)
  await act(async () => root.render(<CalendarController data={data} />))
  expect(host.querySelector('[data-calendar-skeleton]')).toBeNull()
  expect(host.querySelector('article')).not.toBeNull()
})

it('refreshes after an explicitly confirmed skip without triggering a move', async () => {
  skip.mockResolvedValue({ success: true, providerCancellationRequired: false })
  await act(async () => root.render(<CalendarController data={calendarFixture()} />))
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="View Easy run details"]')!.click(),
  )
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Skip Easy run"]')!.click(),
  )
  expect(skip).not.toHaveBeenCalled()
  await act(async () =>
    host.querySelector<HTMLButtonElement>('dialog[open] footer button:last-child')!.click(),
  )
  expect(skip).toHaveBeenCalledOnce()
  expect(refresh).toHaveBeenCalledOnce()
  expect(move).not.toHaveBeenCalled()
})
