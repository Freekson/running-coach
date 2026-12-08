import { describe, expect, it } from 'vitest'
import { safeAppDestination } from './app-destination'

describe('post-login destination', () => {
  it('keeps valid authenticated paths', () => {
    expect(safeAppDestination('/')).toBe('/')
    expect(safeAppDestination('/app/dashboard')).toBe('/')
    expect(safeAppDestination('/training/workout-123')).toBe('/training/workout-123')
  })
  it('retains validated local deep-link queries through sign-in, including legacy links', () => {
    expect(safeAppDestination('/app/training/plan/plan-id?revisionId=version-id')).toBe(
      '/training/plan/plan-id?revisionId=version-id',
    )
    expect(safeAppDestination('/training/plan/new?goalId=g&draftId=d')).toBe(
      '/training/plan/new?goalId=g&draftId=d',
    )
    expect(safeAppDestination('/app/workouts')).toBe('/plans')
    expect(safeAppDestination('/plans?view=past&outcome=CANCELED')).toBe(
      '/plans?view=past&outcome=CANCELED',
    )
  })

  it('falls back to the dashboard for external or malformed paths', () => {
    for (const path of [
      null,
      'https://example.com',
      '//example.com',
      '/\\example.com',
      '/%2f%2fexample.com',
      '/../sign-in',
      '/application',
      '/app?next=https://example.com',
      '/api/me',
      '/app/api/me',
      '/sign-in',
      '/sign-up',
      '/training/../sign-in',
      '/training/%2f%2fevil.test',
      '/training#fragment',
    ]) {
      expect(safeAppDestination(path)).toBe('/')
    }
  })
})
