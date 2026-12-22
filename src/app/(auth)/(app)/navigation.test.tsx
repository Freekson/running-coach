import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'

const { usePathname, useRouter } = vi.hoisted(() => ({
  usePathname: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn() })),
}))

vi.mock('next/navigation', () => ({ usePathname, useRouter }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))
vi.mock('../sign-out-button', () => ({ SignOutButton: () => <button>Sign out</button> }))

import { AppNavigation } from './navigation'
import { AppShellView as AppShell } from './app-shell-view'

beforeEach(() => usePathname.mockReturnValue('/'))

describe('app navigation', () => {
  it('shows only existing user routes and marks the active section', () => {
    const markup = renderToStaticMarkup(<AppNavigation role="USER" />)
    expect([...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
      '/',
      '/goals',
      '/plans',
      '/calendar',
      '/training',
      '/health',
      '/settings',
    ])
    expect(markup).not.toContain('/admin')
    expect(markup).toContain('href="/"')
    expect(markup).toMatch(/href="\/"[^>]*aria-current="page"/)
  })

  it('shows Admin only for an admin and tracks nested routes', () => {
    usePathname.mockReturnValue('/admin/invitations')
    const markup = renderToStaticMarkup(<AppNavigation role="ADMIN" />)
    expect(markup).toMatch(/href="\/admin"[^>]*aria-current="page"/)
    expect(markup.match(/href="\/admin"/g)).toHaveLength(1)
    expect([...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
      '/',
      '/goals',
      '/plans',
      '/calendar',
      '/training',
      '/health',
      '/settings',
      '/admin',
    ])
  })

  it.each(['/goals', '/goals/new', '/goals/9dd75c80-6ea2-4ce7-b715-a79b2d4d8836/edit'])(
    'highlights Goals and expands Training for %s',
    (path) => {
      usePathname.mockReturnValue(path)
      const markup = renderToStaticMarkup(<AppNavigation role="USER" />)
      expect(markup).toMatch(/href="\/goals"[^>]*aria-current="page"/)
      expect(markup).toContain('aria-expanded="true"')
      expect(markup).not.toMatch(/href="\/training"[^>]*aria-current="page"/)
      expect(markup).not.toContain('/training/goals')
    },
  )

  it.each([
    '/plans',
    '/training/plan/new',
    '/training/plan/refresh',
    '/training/plan/owned',
    '/training/assessment/owned',
  ])('highlights Plans and expands Training for %s', (path) => {
    usePathname.mockReturnValue(path)
    const markup = renderToStaticMarkup(<AppNavigation role="USER" />)
    expect(markup).toMatch(/href="\/plans"[^>]*aria-current="page"/)
    expect(markup).not.toContain('/workouts')
    expect(markup).not.toMatch(/href="\/training"[^>]*aria-current="page"/)
    expect(markup).toContain('aria-expanded="true"')
  })

  it('shows an email fallback and sign-out when the user has no name', () => {
    const markup = renderToStaticMarkup(
      <AppShell
        user={{ id: 'user-a', role: 'USER', email: 'a@example.test' }}
        measurementSystem="METRIC"
      >
        <h1>Dashboard</h1>
      </AppShell>,
    )
    expect(markup).toContain('a@example.test')
    expect(markup).toContain('Signed in as')
    expect(markup).toMatch(/aria-hidden="true">A<\/span>/)
    expect(markup).toContain('Sign out')
    expect(markup).toContain('<h1>Dashboard</h1>')
  })

  it('renders the sidebar and highlights Plans on the assessment page', () => {
    usePathname.mockReturnValue('/training/assessment/owned')
    const markup = renderToStaticMarkup(
      <AppShell
        user={{ id: 'user-a', role: 'USER', email: 'a@example.test' }}
        measurementSystem="METRIC"
      >
        <main>Your easy assessment</main>
      </AppShell>,
    )
    expect(markup).toContain('aria-label="App sidebar"')
    expect(markup).toMatch(/href="\/plans"[^>]*aria-current="page"/)
    expect(markup).toContain('Your easy assessment')
  })

  it('shows the user name and its initial without exposing email in the sidebar', () => {
    const markup = renderToStaticMarkup(
      <AppShell
        user={{ id: 'user-a', role: 'USER', email: 'a@example.test', name: 'Avery Runner' }}
        measurementSystem="METRIC"
      >
        <h1>Dashboard</h1>
      </AppShell>,
    )
    expect(markup).toContain('Signed in as')
    expect(markup).toContain('Avery Runner')
    expect(markup).toMatch(/aria-hidden="true">A<\/span>/)
    expect(markup).not.toContain('a@example.test')
  })

  it('prefers the saved display name over the registration name and email', () => {
    const markup = renderToStaticMarkup(
      <AppShell
        user={{
          id: 'user-a',
          role: 'USER',
          email: 'a@example.test',
          name: 'Avery Runner',
          displayName: 'Trail Runner',
        }}
        measurementSystem="METRIC"
      >
        <h1>Dashboard</h1>
      </AppShell>,
    )
    expect(markup).toContain('Trail Runner')
    expect(markup).toMatch(/aria-hidden="true">T<\/span>/)
    expect(markup).not.toContain('Avery Runner')
    expect(markup).not.toContain('a@example.test')
  })

  it('shows admin access in navigation without a role badge in the account block', () => {
    const markup = renderToStaticMarkup(
      <AppShell
        user={{ id: 'admin-a', role: 'ADMIN', email: 'admin@example.test' }}
        measurementSystem="METRIC"
      >
        <h1>Dashboard</h1>
      </AppShell>,
    )
    expect(markup).toContain('href="/admin"')
    expect(markup).not.toContain('badge--admin')
    expect(markup).not.toContain('ADMIN')
  })
})

it('highlights Calendar and expands Training', () => {
  usePathname.mockReturnValue('/calendar')
  const markup = renderToStaticMarkup(<AppNavigation role="USER" />)
  expect(markup).toMatch(/href="\/calendar"[^>]*aria-current="page"/)
  expect(markup).toContain('aria-expanded="true"')
})
