import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({
  begin: vi.fn(),
  save: vi.fn(),
  snapshot: vi.fn(),
  record: vi.fn(),
  status: vi.fn(),
}))
vi.mock('@/server/provider/vault', async (original) => ({
  ...(await original<typeof import('@/server/provider/vault')>()),
  beginProviderApiKeyWrite: mocks.begin,
  saveProviderApiKey: mocks.save,
  readProviderApiKeySnapshot: mocks.snapshot,
  recordProviderApiKeyAccess: mocks.record,
  getProviderConnectionStatus: mocks.status,
}))
import { getOwnerContext } from '@/server/authorization/ownership'
import { connectIntervals, testIntervalsConnection } from './connection'
const owner = getOwnerContext({ id: 'owner-a', role: 'USER', email: null })
const other = getOwnerContext({ id: 'owner-b', role: 'ADMIN', email: null })
const version = { id: 'connection-a', version: '123' }
const fetcher = vi.fn()
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetcher)
  mocks.begin.mockResolvedValue(version)
  mocks.snapshot.mockResolvedValue({ key: 'synthetic-saved-key', nonce: new Uint8Array([1]) })
})
it.each([owner, other])(
  'saves a validated key atomically for the verified owner',
  async (context) => {
    fetcher.mockResolvedValueOnce(Response.json([]))
    await connectIntervals(context, 'synthetic-candidate-key')
    expect(mocks.begin).toHaveBeenCalledWith(context, 'INTERVALS')
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
      context,
      'INTERVALS',
      'synthetic-candidate-key',
      {
        expectedConnectionVersion: version,
        verifiedIntervalsCalendar: true,
      },
    )
  },
)
it.each([401, 403, 429, 503])(
  'does not replace or mark the old key rejected on candidate HTTP %s',
  async (status) => {
    fetcher.mockResolvedValueOnce(new Response('private provider message', { status }))
    await expect(connectIntervals(owner, 'synthetic-candidate-key')).rejects.toThrow(
      'could not be verified',
    )
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  },
)
it('preserves the old key and status on network failure, including saved-key checks', async () => {
  fetcher.mockRejectedValue(new Error('raw private transport detail'))
  await expect(connectIntervals(owner, 'synthetic-candidate-key')).rejects.toMatchObject({
    code: 'PROVIDER_UNAVAILABLE',
  })
  await expect(testIntervalsConnection(owner)).rejects.toMatchObject({
    code: 'PROVIDER_UNAVAILABLE',
  })
  expect(mocks.record).not.toHaveBeenCalled()
  expect(mocks.save).not.toHaveBeenCalled()
})
it('can recheck an errored saved credential without permitting provider writes', async () => {
  fetcher.mockResolvedValueOnce(Response.json([]))
  await testIntervalsConnection(owner)
  expect(mocks.snapshot).toHaveBeenCalledWith(owner, 'INTERVALS', { forVerification: true })
  expect(mocks.record).toHaveBeenCalledWith(owner, 'INTERVALS', new Uint8Array([1]), 'VERIFIED')
})
