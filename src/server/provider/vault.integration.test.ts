import { testGarminAccountId } from '@/server/garmin/test-identity'
import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'

const { isVerifiedCurrentUser } = vi.hoisted(() => ({ isVerifiedCurrentUser: vi.fn(() => true) }))
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser }))

import {
  getOwnerContext,
  OwnedResourceNotFoundError,
  requireOwnedConnection,
} from '@/server/authorization/ownership'
import { getPrismaClient } from '@/server/db/client'
import {
  deleteAllImportedGarminData,
  disconnectProvider,
  GarminAccountMismatchError,
  getProviderConnectionStatus,
  readProviderApiKey,
  readProviderApiKeySnapshot,
  recordProviderApiKeyAccess,
  saveProviderApiKey,
  beginProviderApiKeyWrite,
  CredentialWriteConflictError,
} from './vault'
import { CredentialUnavailableError } from './credential-crypto'
import { connectIntervals, testIntervalsConnection } from '@/server/intervals/connection'
import { preflightIntervalsPace } from '@/server/intervals/pace-preflight'
import { IntervalsPaceConsentRequiredError } from '@/server/intervals/pace-consent'
import { getIntervalsPaceStatus } from '@/server/intervals/pace-state'

const requested = process.env.npm_lifecycle_event === 'test:db'
if (requested) config()
const enabled =
  requested &&
  (process.env.APP_DATABASE_ENV === 'test' || process.env.APP_DATABASE_ENV === 'development') &&
  Boolean(process.env.DATABASE_URL) &&
  Boolean(process.env.DIRECT_URL) &&
  !process.env.VERCEL_ENV
if (requested && !enabled) throw new Error('test:db requires an isolated development/test database')

describe.skipIf(!enabled)('provider vault on isolated PostgreSQL', () => {
  let prisma: PrismaClient
  const prefix = `run-21-${randomUUID()}`
  const oldVersion = process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION
  const oldKey = process.env.CREDENTIAL_ENCRYPTION_KEY_V1

  beforeAll(async () => {
    process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION = '1'
    process.env.CREDENTIAL_ENCRYPTION_KEY_V1 = Buffer.alloc(32, 41).toString('base64')
    prisma = await getPrismaClient()
  })
  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
      await prisma.$disconnect()
    }
    if (oldVersion === undefined) delete process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION
    else process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION = oldVersion
    if (oldKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY_V1
    else process.env.CREDENTIAL_ENCRYPTION_KEY_V1 = oldKey
  })

  it('isolates pace configuration checkpoints and encrypted keys for two owners, including replacement', async () => {
    const a = await prisma.user.create({ data: { authSubject: `${prefix}-pace-a` } })
    const b = await prisma.user.create({ data: { authSubject: `${prefix}-pace-b`, role: 'ADMIN' } })
    const ownerA = getOwnerContext({ id: a.id, role: 'USER', email: null })
    const ownerB = getOwnerContext({ id: b.id, role: 'ADMIN', email: null })
    const keyA = 'synthetic-pace-db-key-a'
    const keyB = 'synthetic-pace-db-key-b'
    await saveProviderApiKey(ownerA, 'INTERVALS', keyA)
    await saveProviderApiKey(ownerB, 'INTERVALS', keyB)
    const settings = new Map<
      string,
      {
        id: number
        types: string[]
        threshold_pace: number | null
        pace_zones: number[] | null
        pace_zone_names: string[] | null
      }
    >([
      [
        keyA,
        { id: 123, types: ['Run'], threshold_pace: null, pace_zones: null, pace_zone_names: null },
      ],
      [
        keyB,
        {
          id: 456,
          types: ['Run'],
          threshold_pace: 4,
          pace_zones: [80, 100, 999],
          pace_zone_names: ['A', 'B', 'C'],
        },
      ],
    ])
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toContain('/athlete/0/sport-settings')
      const authorization = new Headers(init?.headers).get('Authorization')
      const key = [...settings.keys()].find(
        (value) => authorization === `Basic ${Buffer.from(`API_KEY:${value}`).toString('base64')}`,
      )
      if (!key) return new Response(null, { status: 401 })
      if (init?.method === 'PUT') {
        const patch: unknown = JSON.parse(String(init.body))
        if (!patch || typeof patch !== 'object') throw new Error('Invalid patch')
        Object.assign(settings.get(key)!, patch)
        return Response.json(settings.get(key))
      }
      return Response.json([settings.get(key)])
    })
    try {
      const challenge = await preflightIntervalsPace(ownerA).catch((error: unknown) => {
        if (!(error instanceof IntervalsPaceConsentRequiredError)) throw error
        return error.confirmation
      })
      if (!('token' in challenge)) throw new Error('Expected configuration confirmation')
      expect(
        (await preflightIntervalsPace(ownerA, { paceConsent: challenge })).summary.source,
      ).toBe('technical-delivery-reference')
      expect((await getIntervalsPaceStatus(ownerB)).status).toBe('NOT_CHECKED')
      expect((await preflightIntervalsPace(ownerB)).summary.source).toBe(
        'existing-user-configuration',
      )
      const checkpointA = await prisma.syncCursor.findFirstOrThrow({
        where: { userId: a.id, dataType: 'INTERVALS_PACE_PREFLIGHT_V1' },
      })
      const checkpointB = await prisma.syncCursor.findFirstOrThrow({
        where: { userId: b.id, dataType: 'INTERVALS_PACE_PREFLIGHT_V1' },
      })
      expect(checkpointA.connectionId).not.toBe(checkpointB.connectionId)
      expect(JSON.stringify(checkpointA.cursorOrCheckpoint)).not.toContain(keyA)
      expect(settings.get(keyB)?.threshold_pace).toBe(4)
      await saveProviderApiKey(ownerA, 'INTERVALS', 'synthetic-pace-db-replacement')
      expect((await getIntervalsPaceStatus(ownerA)).status).toBe('NOT_CHECKED')
      expect((await getIntervalsPaceStatus(ownerB)).status).toBe('READY')
      settings.set('synthetic-pace-db-replacement', settings.get(keyA)!)
      expect((await preflightIntervalsPace(ownerA)).summary.source).toBe(
        'technical-delivery-reference',
      )
      const restored = await prisma.syncCursor.findFirstOrThrow({
        where: { userId: a.id, dataType: 'INTERVALS_PACE_PREFLIGHT_V1' },
      })
      expect(restored.cursorOrCheckpoint).toMatchObject({
        referenceVersion: 1,
        technicalReferenceMps: expect.closeTo(1000 / 300, 12),
      })
      expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
      await saveProviderApiKey(ownerA, 'INTERVALS', 'synthetic-pace-db-other-account')
      settings.set('synthetic-pace-db-other-account', { ...settings.get(keyA)!, id: 789 })
      expect((await preflightIntervalsPace(ownerA)).summary.source).toBe(
        'existing-user-configuration',
      )
      await disconnectProvider(ownerA, 'INTERVALS')
      expect((await getIntervalsPaceStatus(ownerA)).status).toBe('NOT_CHECKED')
      await saveProviderApiKey(ownerA, 'INTERVALS', keyA)
      expect((await preflightIntervalsPace(ownerA)).summary.source).toBe(
        'technical-delivery-reference',
      )
      expect((await getIntervalsPaceStatus(ownerB)).status).toBe('READY')
      await disconnectProvider(ownerB, 'INTERVALS')
      expect((await getIntervalsPaceStatus(ownerB)).status).toBe('NOT_CHECKED')
    } finally {
      fetcher.mockRestore()
    }
  })

  it('keeps two Intervals accounts independent through connect, test, replacement and disconnect', async () => {
    const a = await prisma.user.create({ data: { authSubject: `${prefix}-intervals-a` } })
    const b = await prisma.user.create({
      data: { authSubject: `${prefix}-intervals-b`, role: 'ADMIN' },
    })
    const ownerA = getOwnerContext({ id: a.id, role: 'USER', email: null })
    const ownerB = getOwnerContext({ id: b.id, role: 'ADMIN', email: null })
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
    try {
      await connectIntervals(ownerA, 'synthetic-intervals-db-owner-a')
      await expect(testIntervalsConnection(ownerB)).rejects.toBeInstanceOf(
        CredentialUnavailableError,
      )
      await connectIntervals(ownerB, 'synthetic-intervals-db-owner-b')
      expect((await testIntervalsConnection(ownerA)).status).toBe('CONNECTED')
      expect((await getProviderConnectionStatus(ownerB, 'INTERVALS')).status).toBe('CONNECTED')
      expect((await testIntervalsConnection(ownerB)).status).toBe('CONNECTED')
      const original = await readProviderApiKeySnapshot(ownerA, 'INTERVALS')
      await connectIntervals(ownerA, 'synthetic-intervals-db-replacement')
      await recordProviderApiKeyAccess(ownerA, 'INTERVALS', original.nonce, 'REJECTED')
      await recordProviderApiKeyAccess(ownerB, 'INTERVALS', original.nonce, 'REJECTED')
      expect((await getProviderConnectionStatus(ownerA, 'INTERVALS')).status).toBe('CONNECTED')
      expect((await getProviderConnectionStatus(ownerB, 'INTERVALS')).status).toBe('CONNECTED')
      const connection = await prisma.integrationConnection.findUniqueOrThrow({
        where: { userId_provider: { userId: a.id, provider: 'INTERVALS' } },
        include: { credential: true },
      })
      expect(Buffer.from(connection.credential!.ciphertext).toString()).not.toContain(
        'synthetic-intervals',
      )
      await disconnectProvider(ownerA, 'INTERVALS')
      await expect(testIntervalsConnection(ownerA)).rejects.toBeInstanceOf(
        CredentialUnavailableError,
      )
      expect(await readProviderApiKey(ownerB, 'INTERVALS')).toBe('synthetic-intervals-db-owner-b')
      await disconnectProvider(ownerB, 'INTERVALS')
      expect(
        await prisma.integrationCredential.count({ where: { userId: { in: [a.id, b.id] } } }),
      ).toBe(0)
      expect(
        await prisma.integrationConnection.count({
          where: { userId: { in: [a.id, b.id] }, provider: 'GARMIN' },
        }),
      ).toBe(0)
    } finally {
      fetcher.mockRestore()
    }
  })

  it.each(['initial', 'replacement', 'reconnect'])(
    'rejects a delayed %s save after Disconnect on PostgreSQL',
    async (scenario) => {
      const user = await prisma.user.create({
        data: { authSubject: `${prefix}-delayed-${scenario}` },
      })
      const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
      const fetcher = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () => Response.json([]))
      let release: (response: Response) => void = () => {}
      let started: () => void = () => {}
      const checking = new Promise<void>((resolve) => {
        started = resolve
      })
      const providerResponse = new Promise<Response>((resolve) => {
        release = resolve
      })
      try {
        if (scenario !== 'initial') await connectIntervals(owner, 'synthetic-original-race-key')
        if (scenario === 'reconnect') await disconnectProvider(owner, 'INTERVALS')
        fetcher.mockImplementationOnce(async () => {
          started()
          return providerResponse
        })
        const delayed = connectIntervals(owner, 'synthetic-delayed-race-key')
        const rejected = expect(delayed).rejects.toBeInstanceOf(CredentialWriteConflictError)
        await checking
        await disconnectProvider(owner, 'INTERVALS')
        release(Response.json([]))
        await rejected
        expect((await getProviderConnectionStatus(owner, 'INTERVALS')).status).toBe('DISCONNECTED')
        expect(await prisma.integrationCredential.count({ where: { userId: user.id } })).toBe(0)
      } finally {
        release(Response.json([]))
        fetcher.mockRestore()
      }
    },
  )

  it('rejects a stale replacement and enforces the write version under concurrent saves', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-write-version` } })
    const other = await prisma.user.create({
      data: { authSubject: `${prefix}-write-version-other`, role: 'ADMIN' },
    })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const otherOwner = getOwnerContext({ id: other.id, role: 'ADMIN', email: null })
    const original = await beginProviderApiKeyWrite(owner, 'INTERVALS')
    await expect(
      saveProviderApiKey(otherOwner, 'INTERVALS', 'synthetic-cross-owner-version-key', {
        expectedConnectionVersion: original,
      }),
    ).rejects.toBeInstanceOf(CredentialWriteConflictError)
    expect(await prisma.integrationCredential.count({ where: { userId: other.id } })).toBe(0)
    await saveProviderApiKey(owner, 'INTERVALS', 'synthetic-newer-version-key', {
      expectedConnectionVersion: original,
    })
    await expect(
      saveProviderApiKey(owner, 'INTERVALS', 'synthetic-stale-version-key', {
        expectedConnectionVersion: original,
      }),
    ).rejects.toBeInstanceOf(CredentialWriteConflictError)
    expect(await readProviderApiKey(owner, 'INTERVALS')).toBe('synthetic-newer-version-key')

    const expected = await beginProviderApiKeyWrite(owner, 'INTERVALS')
    const keys = ['synthetic-concurrent-key-a', 'synthetic-concurrent-key-b']
    const outcomes = await Promise.allSettled(
      keys.map((key) =>
        saveProviderApiKey(owner, 'INTERVALS', key, { expectedConnectionVersion: expected }),
      ),
    )
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const failure = outcomes.find((result) => result.status === 'rejected')
    expect(failure?.reason).toBeInstanceOf(CredentialWriteConflictError)
    const winner = outcomes.findIndex((result) => result.status === 'fulfilled')
    expect(await readProviderApiKey(owner, 'INTERVALS')).toBe(keys[winner])
  })

  it('can test the same saved key after a Cloudflare challenge on PostgreSQL', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-cloudflare` } })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
    try {
      await connectIntervals(owner, 'synthetic-cloudflare-working-key')
      await testIntervalsConnection(owner)
      const original = await readProviderApiKeySnapshot(owner, 'INTERVALS')
      fetcher.mockResolvedValueOnce(
        new Response('<html>Challenge</html>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
        }),
      )
      await expect(testIntervalsConnection(owner)).rejects.toMatchObject({
        code: 'PROVIDER_UNAVAILABLE',
      })
      expect((await getProviderConnectionStatus(owner, 'INTERVALS')).status).toBe('CONNECTED')
      expect((await readProviderApiKeySnapshot(owner, 'INTERVALS')).nonce).toEqual(original.nonce)
      expect((await testIntervalsConnection(owner)).status).toBe('CONNECTED')
    } finally {
      fetcher.mockRestore()
    }
  })

  it('re-verifies a legacy saved key with a nonce guard before enabling imports', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-legacy-key` } })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const accountId = testGarminAccountId(owner)
    const key = 'synthetic-legacy-saved-key'
    await saveProviderApiKey(owner, 'GARMIN', key, { verifiedGarminAccountId: accountId })
    const snapshot = await readProviderApiKeySnapshot(owner, 'GARMIN')
    await prisma.integrationConnection.update({
      where: { userId_provider: { userId: user.id, provider: 'GARMIN' } },
      data: { externalAccountId: null },
    })
    expect((await getProviderConnectionStatus(owner, 'GARMIN')).status).toBe(
      'VERIFICATION_REQUIRED',
    )
    await expect(
      saveProviderApiKey(owner, 'GARMIN', key, {
        verifiedGarminAccountId: accountId,
        expectedCredentialNonce: new Uint8Array([9]),
      }),
    ).rejects.toBeInstanceOf(CredentialUnavailableError)
    expect((await readProviderApiKeySnapshot(owner, 'GARMIN')).accountId).toBeNull()
    await saveProviderApiKey(owner, 'GARMIN', key, {
      verifiedGarminAccountId: accountId,
      expectedCredentialNonce: snapshot.nonce,
    })
    expect((await getProviderConnectionStatus(owner, 'GARMIN')).status).toBe('CONNECTED')
    expect((await readProviderApiKeySnapshot(owner, 'GARMIN')).accountId).toBe(accountId)
  })

  it('enforces unique ownership, encryption, replacement and local removal', async () => {
    const a = await prisma.user.create({ data: { authSubject: `${prefix}-a` } })
    const b = await prisma.user.create({ data: { authSubject: `${prefix}-b`, role: 'ADMIN' } })
    const ownerA = getOwnerContext({ id: a.id, role: 'USER', email: null })
    const ownerB = getOwnerContext({ id: b.id, role: 'ADMIN', email: null })
    const fakeKey = 'synthetic-key-database-test'

    delete process.env.CREDENTIAL_ENCRYPTION_KEY_V1
    await expect(saveProviderApiKey(ownerA, 'OPENAI', fakeKey)).rejects.toBeInstanceOf(
      CredentialUnavailableError,
    )
    expect(await prisma.integrationConnection.count({ where: { userId: a.id } })).toBe(0)
    process.env.CREDENTIAL_ENCRYPTION_KEY_V1 = Buffer.alloc(32, 41).toString('base64')

    await saveProviderApiKey(ownerA, 'OPENAI', fakeKey)
    const connection = await prisma.integrationConnection.findUniqueOrThrow({
      where: { userId_provider: { userId: a.id, provider: 'OPENAI' } },
      include: { credential: true },
    })
    expect(connection.credential?.userId).toBe(a.id)
    expect(Buffer.from(connection.credential!.ciphertext).toString()).not.toContain(fakeKey)
    expect(await readProviderApiKey(ownerA, 'OPENAI')).toBe(fakeKey)
    expect((await getProviderConnectionStatus(ownerB, 'OPENAI')).status).toBe('DISCONNECTED')
    await expect(readProviderApiKey(ownerB, 'OPENAI')).rejects.toBeInstanceOf(
      CredentialUnavailableError,
    )
    await saveProviderApiKey(ownerA, 'GARMIN', 'synthetic-garmin-key-database-test', {
      verifiedGarminAccountId: testGarminAccountId(ownerA),
    })
    expect((await getProviderConnectionStatus(ownerA, 'GARMIN')).status).toBe('CONNECTED')
    expect(await readProviderApiKey(ownerA, 'GARMIN')).toBe('synthetic-garmin-key-database-test')
    await expect(readProviderApiKey(ownerB, 'GARMIN')).rejects.toBeInstanceOf(
      CredentialUnavailableError,
    )
    const originalGarmin = await readProviderApiKeySnapshot(ownerA, 'GARMIN')
    await recordProviderApiKeyAccess(ownerB, 'GARMIN', originalGarmin.nonce, 'REJECTED')
    expect((await getProviderConnectionStatus(ownerA, 'GARMIN')).status).toBe('CONNECTED')
    await recordProviderApiKeyAccess(ownerA, 'GARMIN', originalGarmin.nonce, 'VERIFIED')
    expect((await getProviderConnectionStatus(ownerA, 'GARMIN')).status).toBe('CONNECTED')
    await saveProviderApiKey(ownerA, 'GARMIN', 'replacement-garmin-database-key', {
      verifiedGarminAccountId: testGarminAccountId(ownerA),
    })
    const replacementGarmin = await readProviderApiKeySnapshot(ownerA, 'GARMIN')
    await recordProviderApiKeyAccess(ownerA, 'GARMIN', originalGarmin.nonce, 'REJECTED')
    expect((await getProviderConnectionStatus(ownerA, 'GARMIN')).status).toBe('CONNECTED')
    await recordProviderApiKeyAccess(ownerA, 'GARMIN', replacementGarmin.nonce, 'REJECTED')
    expect((await getProviderConnectionStatus(ownerA, 'GARMIN')).status).toBe('ERROR')
    await expect(readProviderApiKey(ownerA, 'GARMIN')).rejects.toBeInstanceOf(
      CredentialUnavailableError,
    )
    const uncredentialedConnection = await prisma.integrationConnection.create({
      data: { userId: a.id, provider: 'INTERVALS', authMethod: 'API_KEY' },
    })
    await expect(
      requireOwnedConnection(ownerB, uncredentialedConnection.id),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(
      prisma.integrationCredential.create({
        data: {
          userId: b.id,
          connectionId: uncredentialedConnection.id,
          ciphertext: Buffer.from([1]),
          nonce: Buffer.alloc(12),
          authTag: Buffer.alloc(16),
          encryptionKeyVersion: 1,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' })
    expect(await prisma.integrationCredential.count({ where: { userId: b.id } })).toBe(0)
    expect(
      await prisma.integrationCredential.count({
        where: { connectionId: uncredentialedConnection.id },
      }),
    ).toBe(0)
    expect(await readProviderApiKey(ownerA, 'OPENAI')).toBe(fakeKey)

    await saveProviderApiKey(ownerA, 'OPENAI', 'replacement-database-test')
    expect(
      await prisma.integrationConnection.count({ where: { userId: a.id, provider: 'OPENAI' } }),
    ).toBe(1)
    expect(await readProviderApiKey(ownerA, 'OPENAI')).toBe('replacement-database-test')
    await disconnectProvider(ownerB, 'OPENAI')
    expect(await readProviderApiKey(ownerA, 'OPENAI')).toBe('replacement-database-test')
    await disconnectProvider(ownerA, 'OPENAI')
    await disconnectProvider(ownerA, 'GARMIN')
    expect(await prisma.integrationCredential.count({ where: { userId: a.id } })).toBe(0)
    await expect(readProviderApiKey(ownerA, 'OPENAI')).rejects.toBeInstanceOf(
      CredentialUnavailableError,
    )
    await expect(readProviderApiKey(ownerA, 'GARMIN')).rejects.toBeInstanceOf(
      CredentialUnavailableError,
    )
  })

  it('keeps one verified account per user, preserves history on disconnect, and deletes only Garmin imports on reset', async () => {
    const a = await prisma.user.create({ data: { authSubject: `${prefix}-policy-a` } })
    const b = await prisma.user.create({ data: { authSubject: `${prefix}-policy-b` } })
    const ownerA = getOwnerContext({ id: a.id, role: 'USER', email: null })
    const ownerB = getOwnerContext({ id: b.id, role: 'USER', email: null })
    const accountId = testGarminAccountId(ownerA)
    const anotherId = testGarminAccountId(ownerB)
    await saveProviderApiKey(ownerA, 'GARMIN', 'synthetic-first-policy-key', {
      verifiedGarminAccountId: accountId,
    })
    const first = await readProviderApiKeySnapshot(ownerA, 'GARMIN')
    await expect(
      saveProviderApiKey(ownerA, 'GARMIN', 'synthetic-wrong-policy-key', {
        verifiedGarminAccountId: anotherId,
      }),
    ).rejects.toBeInstanceOf(GarminAccountMismatchError)
    expect((await readProviderApiKeySnapshot(ownerA, 'GARMIN')).key).toBe(
      'synthetic-first-policy-key',
    )
    await expect(
      saveProviderApiKey(ownerB, 'GARMIN', 'synthetic-cross-owner-key', {
        verifiedGarminAccountId: accountId,
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_ALREADY_LINKED' })
    const initialConnection = await prisma.integrationConnection.findUniqueOrThrow({
      where: { userId_provider: { userId: a.id, provider: 'GARMIN' } },
    })
    await prisma.syncCursor.create({
      data: {
        userId: a.id,
        connectionId: initialConnection.id,
        dataType: 'ACTIVITIES',
        cursorOrCheckpoint: { version: 1, actionRequired: true, nextDate: '2026-11-07' },
      },
    })
    const retryAt = new Date(Date.now() + 60_000)
    await prisma.garminImportRateLimit.create({
      data: { userId: a.id, count: 1, windowStartedAt: new Date(), providerRetryAt: retryAt },
    })
    await saveProviderApiKey(ownerA, 'GARMIN', 'synthetic-rotated-policy-key', {
      verifiedGarminAccountId: accountId,
    })
    expect(
      (await prisma.garminImportRateLimit.findUniqueOrThrow({ where: { userId: a.id } }))
        .providerRetryAt,
    ).toEqual(retryAt)
    expect(
      (
        await prisma.syncCursor.findUniqueOrThrow({
          where: {
            connectionId_dataType: { connectionId: initialConnection.id, dataType: 'ACTIVITIES' },
          },
        })
      ).cursorOrCheckpoint,
    ).toMatchObject({ actionRequired: false, nextDate: '2026-11-07' })
    const rotated = await readProviderApiKeySnapshot(ownerA, 'GARMIN')
    expect(rotated.accountId).toBe(accountId)
    expect(rotated.nonce).not.toEqual(first.nonce)
    const garmin = await prisma.activity.create({
      data: {
        userId: a.id,
        sourceProvider: 'GARMIN',
        garminAccountId: accountId,
        externalActivityId: 'policy-activity',
        sportType: 'RUNNING',
        startedAt: new Date('2026-11-07T07:00:00Z'),
        listStartedAt: new Date('2026-11-07T07:00:00Z'),
      },
    })
    const assessmentGoal = await prisma.goal.create({
      data: {
        userId: a.id,
        name: `${prefix}-assessment-goal`,
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const missed = {
      id: randomUUID(),
      date: '2026-11-06',
      timezone: 'UTC',
      definition: {
        schemaVersion: 1 as const,
        name: 'Easy assessment',
        sport: 'RUNNING' as const,
        steps: [
          {
            type: 'step' as const,
            termination: { type: 'time' as const, durationSeconds: 600 },
            target: { type: 'free' as const },
          },
        ],
      },
    }
    const assessmentResult = {
      activityId: garmin.id,
      durationSeconds: 360,
      source: 'GARMIN',
      missedSessions: [missed],
      assessmentSetup: { draftId: randomUUID(), maxSessionMinutes: 10 },
    }
    const linkedAssessment = await prisma.goalAssessment.create({
      data: {
        userId: a.id,
        setupId: (
          await prisma.planSetup.create({ data: { userId: a.id, goalId: assessmentGoal.id } })
        ).id,
        policyVersion: 'initial-assessment-v2',
        status: 'READY_TO_PLAN',
        scheduledDate: new Date('2026-11-07T00:00:00Z'),
        timezone: 'UTC',
        definition: { schemaVersion: 1, name: 'Optional easy run', sport: 'RUNNING', steps: [] },
        activityId: garmin.id,
        result: assessmentResult,
        effort: 'easy',
        discomfort: false,
        stoppedEarly: false,
      },
    })
    await prisma.activityLap.create({
      data: { userId: a.id, activityId: garmin.id, lapIndex: 0, sourceRecordType: 'FIT_LAP' },
    })
    await prisma.activity.create({
      data: {
        userId: a.id,
        sourceProvider: 'INTERVALS',
        externalActivityId: 'unrelated',
        sportType: 'RUNNING',
        startedAt: new Date('2026-11-07T08:00:00Z'),
        listStartedAt: new Date('2026-11-07T08:00:00Z'),
      },
    })
    await prisma.dailyHealthMetric.create({
      data: {
        userId: a.id,
        sourceProvider: 'GARMIN',
        garminAccountId: accountId,
        localDate: new Date('2026-11-07T00:00:00Z'),
        sourceTimezone: 'UTC',
        restingHrBpm: 50,
        summaryFetchedAt: new Date('2026-11-08T00:00:00Z'),
      },
    })
    const connection = await prisma.integrationConnection.findUniqueOrThrow({
      where: { userId_provider: { userId: a.id, provider: 'GARMIN' } },
    })
    await prisma.syncCursor.create({
      data: {
        userId: a.id,
        connectionId: connection.id,
        dataType: 'HEALTH',
        cursorOrCheckpoint: { nextDate: '2026-11-08' },
      },
    })
    await prisma.syncRun.create({
      data: { userId: a.id, connectionId: connection.id, jobType: 'HEALTH' },
    })
    await disconnectProvider(ownerA, 'GARMIN')
    expect(await prisma.activity.count({ where: { userId: a.id, sourceProvider: 'GARMIN' } })).toBe(
      1,
    )
    expect(await prisma.dailyHealthMetric.count({ where: { userId: a.id } })).toBe(1)
    await expect(
      saveProviderApiKey(ownerA, 'GARMIN', 'synthetic-wrong-reconnect-key', {
        verifiedGarminAccountId: anotherId,
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' })
    await saveProviderApiKey(ownerA, 'GARMIN', 'synthetic-reconnected-key', {
      verifiedGarminAccountId: accountId,
    })
    await deleteAllImportedGarminData(ownerB)
    expect((await readProviderApiKeySnapshot(ownerA, 'GARMIN')).accountId).toBe(accountId)
    await deleteAllImportedGarminData(ownerA)
    await expect(
      prisma.goalAssessment.findUniqueOrThrow({ where: { id: linkedAssessment.id } }),
    ).resolves.toMatchObject({
      activityId: null,
      result: { missedSessions: [missed], assessmentSetup: assessmentResult.assessmentSetup },
      status: 'NO_DATA',
      effort: null,
      discomfort: null,
      stoppedEarly: null,
    })
    expect(await prisma.activity.count({ where: { userId: a.id, sourceProvider: 'GARMIN' } })).toBe(
      0,
    )
    expect(await prisma.activityLap.count({ where: { userId: a.id } })).toBe(0)
    expect(
      await prisma.dailyHealthMetric.count({ where: { userId: a.id, sourceProvider: 'GARMIN' } }),
    ).toBe(0)
    expect(await prisma.syncRun.count({ where: { userId: a.id } })).toBe(0)
    expect(await prisma.syncCursor.count({ where: { userId: a.id } })).toBe(0)
    expect(await prisma.garminImportRateLimit.count({ where: { userId: a.id } })).toBe(0)
    expect(
      await prisma.activity.count({ where: { userId: a.id, sourceProvider: 'INTERVALS' } }),
    ).toBe(1)
    await saveProviderApiKey(ownerA, 'GARMIN', 'synthetic-another-account-key', {
      verifiedGarminAccountId: anotherId,
    })
    expect((await readProviderApiKeySnapshot(ownerA, 'GARMIN')).accountId).toBe(anotherId)
  })
})
