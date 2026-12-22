// @vitest-environment jsdom
import { act, useEffect, type ComponentPropsWithoutRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppNavigation } from './navigation'
import { NavigationGuardProvider, useNavigationGuard } from './navigation-guard'

const { pathname, push } = vi.hoisted(() => ({ pathname: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({ usePathname: pathname, useRouter: () => ({ push }) }))
vi.mock('next/link', () => ({
  default: ({
    onNavigate,
    href,
    ...props
  }: ComponentPropsWithoutRef<'a'> & {
    onNavigate?: (event: { preventDefault: () => void }) => void
  }) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        event.preventDefault()
        let prevented = false
        onNavigate?.({
          preventDefault: () => {
            prevented = true
          },
        })
        if (!prevented && href) push(href)
      }}
    />
  ),
}))

let host: HTMLDivElement
let root: Root
let desktop: boolean
let proceed: (() => void) | undefined
function BlockLeaving() {
  const { registerBlocker } = useNavigationGuard()
  useEffect(
    () =>
      registerBlocker((next) => {
        proceed = next
      }),
    [registerBlocker],
  )
  return null
}
function render(path = '/plans', guarded = false) {
  pathname.mockReturnValue(path)
  act(() =>
    root.render(
      <NavigationGuardProvider>
        {guarded && <BlockLeaving />}
        <AppNavigation role="USER" />
      </NavigationGuardProvider>,
    ),
  )
}
const trigger = () =>
  host.querySelector<HTMLButtonElement>('button[aria-controls="training-navigation"]')!
const submenu = () => host.querySelector('#training-navigation')!
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  desktop = false
  proceed = undefined
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return desktop
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('shows assessment under Plans when the mobile training menu opens', () => {
  render('/training/assessment/owned')
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
  act(() => trigger().click())
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  expect(host.querySelector('a[href="/plans"]')?.getAttribute('aria-current')).toBe('page')
  expect(host.querySelector('a[href="/training"]')?.getAttribute('aria-current')).toBeNull()
})

it.each(['/goals', '/plans', '/calendar', '/training'])(
  'keeps the mobile menu closed after selecting %s and rendering the destination',
  (destination) => {
    render()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    act(() => trigger().click())
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    act(() =>
      host
        .querySelector<HTMLAnchorElement>(`#training-navigation a[href="${destination}"]`)!
        .click(),
    )
    expect(push).toHaveBeenCalledWith(destination)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(submenu().hasAttribute('inert')).toBe(true)
    render(destination)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
  },
)

it('keeps desktop Training expanded when navigating between its pages', () => {
  desktop = true
  render()
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  act(() => host.querySelector<HTMLAnchorElement>('a[href="/calendar"]')!.click())
  render('/calendar')
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
})

it('waits for approval to leave unsaved edits before closing and navigating', () => {
  render('/plans', true)
  act(() => trigger().click())
  act(() => host.querySelector<HTMLAnchorElement>('a[href="/goals"]')!.click())
  expect(push).not.toHaveBeenCalled()
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  act(() => proceed?.())
  expect(push).toHaveBeenCalledOnce()
  expect(push).toHaveBeenCalledWith('/goals')
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
  render('/goals', true)
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
})

it('closes with Escape and returns focus to the mobile trigger', () => {
  render()
  act(() => trigger().click())
  const link = host.querySelector<HTMLAnchorElement>('a[href="/goals"]')!
  link.focus()
  act(() => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger())
})
