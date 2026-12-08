import { expect, it } from 'vitest'
import { GET } from './route'

it('returns only a fixed public liveness response with no credentials, cookies or deployment details', async () => {
  const response = GET()
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('set-cookie')).toBeNull()
  expect(await response.json()).toEqual({ status: 'ok' })
})
