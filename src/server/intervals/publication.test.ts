import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({ client: vi.fn() }))
vi.mock('@/server/db/client', () => ({ getPrismaClient: mocks.client }))

import { getOwnerContext } from '@/server/authorization/ownership'
import { createIntervalsPublicationService } from './publication'
import { approvedPublicationFixture } from './publication.fixtures'
import { publicationPayloadHash, publicationPayloadSchema } from './publication-contract'

const userId = '00000000-0000-4000-8000-000000000901'
const owner = getOwnerContext({ id: userId, role: 'USER', email: null })
const other = getOwnerContext({
  id: '00000000-0000-4000-8000-000000000902',
  role: 'USER',
  email: null,
})
const source = approvedPublicationFixture(userId)
const { userId: fixtureUserId, ...sourcePayload } = source
const payload = publicationPayloadSchema.parse(sourcePayload)
const payloadHash = publicationPayloadHash(payload)
const receipt = {
  id: '00000000-0000-4000-8000-000000000903',
  userId,
  provider: 'INTERVALS',
  localWorkoutId: source.localWorkoutId,
  approvedRevisionId: source.revisionId,
  publishRevision: 1,
  status: 'SUPERSEDED',
  operation: 'CREATE',
  externalId: `running-coach:${userId}:${source.localWorkoutId}`,
  remoteEventId: null,
  payload,
  payloadHash,
  lastConfirmedPayload: { ...payload, cancelled: true },
  pendingWrite: null,
  leaseToken: null,
  leaseExpiresAt: null,
  attemptCount: 2,
  errorCode: 'STALE_REVISION',
  publishedAt: null,
}
let current = { ...receipt }
const tx = {
  $executeRaw: vi.fn(),
  workoutPublication: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}
const service = createIntervalsPublicationService(async (_tx, context, workoutId) =>
  context.userId === userId && workoutId === source.localWorkoutId ? source : null,
)
const command = {
  localWorkoutId: source.localWorkoutId,
  expectedRevisionId: source.revisionId,
  expectedPublishRevision: 1,
}

beforeEach(() => {
  vi.clearAllMocks()
  current = { ...receipt }
  mocks.client.mockResolvedValue({
    $transaction: (operation: (value: typeof tx) => unknown) => operation(tx),
  })
  tx.workoutPublication.findUnique.mockImplementation(({ where }) =>
    where.userId_provider_localWorkoutId.userId === fixtureUserId ? current : null,
  )
  tx.workoutPublication.update.mockImplementation(({ data }) => Object.assign(current, data))
})

describe('republishing a superseded intent', () => {
  it('queues a fresh revision for the same approved workout and deduplicates repeat clicks', async () => {
    const first = await service.queue(owner, command)
    expect(first).toMatchObject({ status: 'QUEUED', publishRevision: 2, operation: 'CREATE' })
    expect(current.lastConfirmedPayload).toEqual({ ...payload, cancelled: true })
    expect(await service.queue(owner, command)).toEqual(first)
    expect(tx.workoutPublication.update).toHaveBeenCalledTimes(1)
  })

  it('rejects a stale explicit review after another request queued the workout', async () => {
    const reviewed = { ...command, expectedStatus: 'SUPERSEDED', expectedPayloadHash: payloadHash }
    await service.queue(owner, reviewed)
    await expect(service.queue(owner, reviewed)).rejects.toMatchObject({ code: 'STALE_REVISION' })
    expect(tx.workoutPublication.update).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['an unresolved write', { pendingWrite: { kind: 'LEGACY' } }],
    ['an active lease', { leaseToken: '00000000-0000-4000-8000-000000000904' }],
    ['missing readback', { lastConfirmedPayload: null }],
  ])('requires recovery before republishing with %s', async (_label, overrides) => {
    Object.assign(current, overrides)
    await expect(service.queue(owner, command)).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
    expect(tx.workoutPublication.update).not.toHaveBeenCalled()
  })

  it('keeps a published matching receipt unchanged', async () => {
    Object.assign(current, { status: 'PUBLISHED', lastConfirmedPayload: payload })
    await expect(service.queue(owner, command)).resolves.toMatchObject({
      status: 'PUBLISHED',
      publishRevision: 1,
    })
    expect(tx.workoutPublication.update).not.toHaveBeenCalled()
  })

  it('does not expose or republish another owner’s workout', async () => {
    await expect(service.queue(other, command)).rejects.toMatchObject({ code: 'NOT_APPROVED' })
    expect(tx.workoutPublication.update).not.toHaveBeenCalled()
  })
})
