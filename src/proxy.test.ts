import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { APP_PATH_HEADER } from '@/lib/app-destination'
import { config, proxy } from './proxy'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'

describe('app path proxy', () => {
  it('forwards the real pathname instead of a client-supplied header', () => {
    const request = new NextRequest('https://coach.example/training?search=easy&page=2', {
      headers: { [APP_PATH_HEADER]: '/admin' },
    })
    const response = proxy(request)
    expect(response.headers.get(`x-middleware-request-${APP_PATH_HEADER}`)).toBe(
      '/training?search=easy&page=2',
    )
  })
  it.each([
    ['/app', '/'],
    ['/app/dashboard', '/'],
    ['/app/plans?view=past&outcome=CANCELED', '/plans?view=past&outcome=CANCELED'],
    [
      '/app/training/plan/plan-id?revisionId=version-id',
      '/training/plan/plan-id?revisionId=version-id',
    ],
    [
      '/app/training/plan/new?goalId=goal-id&draftId=draft-id',
      '/training/plan/new?goalId=goal-id&draftId=draft-id',
    ],
    ['/app/goals/goal-id/export?draftId=draft-id', '/goals/goal-id/export?draftId=draft-id'],
    ['/app/workouts', '/plans'],
    ['/workouts', '/plans'],
  ])('redirects legacy %s to %s without dropping query state', (path, destination) => {
    const response = proxy(new NextRequest(`https://coach.example${path}`))
    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe(`https://coach.example${destination}`)
    expect(
      proxy(new NextRequest(`https://coach.example${destination}`)).headers.has('location'),
    ).toBe(false)
  })
  it.each([
    '/',
    '/training/plan/new',
    '/plans',
    '/calendar',
    '/health',
    '/goals',
    '/settings',
    '/admin',
    '/app/admin',
  ])('matches protected page %s', (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true)
  })
  it.each([
    '/api/health',
    '/api/me',
    '/api/auth/sign-in/email',
    '/api/internal/db-verify',
    '/sign-in',
    '/sign-up',
    '/_next/static/app.js',
    '/status',
  ])('keeps public/API namespace %s outside page middleware', (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false)
  })
  it('never maps an invented /app/api alias to an API handler', () => {
    expect(proxy(new NextRequest('https://coach.example/app/api/me')).headers.has('location')).toBe(
      false,
    )
  })
})
