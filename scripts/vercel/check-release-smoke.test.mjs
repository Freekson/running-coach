import { expect, it, vi } from 'vitest'
import { checkReleaseSmoke } from './check-release-smoke.mjs'
const token = 'synthetic-verification-token-at-least-32-bytes'

it('checks auth boundaries and DB identity without following redirects or creating accounts', async () => {
  const fetcher = vi.fn(async (_url, init) => {
    expect(init.redirect).toBe('manual')
    const headers = { 'Cache-Control': 'private, no-store' }
    if (_url === 'https://coach.example.test/')
      return new Response(null, { status: 307, headers: { Location: '/sign-in?next=%2F' } })
    if (_url.includes('/app/training/plan/smoke-plan'))
      return new Response(null, {
        status: 308,
        headers: { Location: '/training/plan/smoke-plan?revisionId=smoke-version' },
      })
    if (_url.endsWith('/status')) return new Response(null, { status: 404 })
    if (_url.endsWith('/api/health'))
      return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } })
    if (init.body) {
      expect(JSON.parse(init.body)).toEqual({})
      return new Response(null, {
        status: 403,
        headers: { 'X-Running-Coach-Error': 'invalid-invitation' },
      })
    }
    if (init.method === 'HEAD')
      return new Response(null, { status: init.headers['x-db-verify-token'] ? 204 : 404, headers })
    return new Response(null, { status: 401, headers })
  })
  expect(await checkReleaseSmoke('https://coach.example.test', token, fetcher)).toHaveLength(9)
  expect(fetcher.mock.calls.filter(([, init]) => init.headers['x-db-verify-token'])).toHaveLength(1)
})

it('fails closed on redirects and never echoes response bodies or secret-bearing errors', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('synthetic-health', { status: 302 }))
  await expect(checkReleaseSmoke('https://coach.example.test', token, fetcher)).rejects.toThrow(
    'Release smoke failed: public liveness.',
  )
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it.each([
  Response.json(
    { status: 'ok', environment: 'production' },
    { headers: { 'Cache-Control': 'no-store' } },
  ),
  Response.json({ status: 'ok' }),
  Response.json(
    { status: 'ok' },
    { headers: { 'Cache-Control': 'no-store', 'Set-Cookie': 'synthetic=value' } },
  ),
  new Response('<html>Sign in</html>', {
    headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' },
  }),
])(
  'rejects health payload expansion, caching, cookies or HTML without logging bodies',
  async (response) => {
    await expect(
      checkReleaseSmoke('https://coach.example.test', token, async () => response),
    ).rejects.toThrow('Release smoke failed: public liveness.')
  },
)

it.each([
  'http://public.example.test',
  'https://user:secret@example.test',
  'https://example.test/path',
  'https://example.test?token=secret',
])('rejects unsafe origins before sending a token: %s', async (base) => {
  const fetcher = vi.fn()
  await expect(checkReleaseSmoke(base, token, fetcher)).rejects.toThrow(
    'Supply a bare HTTPS origin',
  )
  expect(fetcher).not.toHaveBeenCalled()
})
