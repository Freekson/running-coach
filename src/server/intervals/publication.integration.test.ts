import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { config } from 'dotenv'
import type { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
import { getPrismaClient } from '@/server/db/client'
import {
  getOwnerContext,
  InvalidOwnerContextError,
  OwnedResourceNotFoundError,
} from '@/server/authorization/ownership'
import { saveProviderApiKey, disconnectProvider } from '@/server/provider/vault'
import { createIntervalsPublicationService } from './publication'
import {
  publicationMapping,
  publicationPayloadSchema,
  publicationPayloadHash,
  publicationWriteTag,
  type ApprovedPublicationWorkout,
  type ApprovedWorkoutReader,
} from './publication-contract'
import { IntervalsPaceConsentRequiredError } from './pace-consent'
import { intervalsPublicationClient } from './publication-client'
import { approvedPublicationFixture, publicationProviderFixture } from './publication.fixtures'

const requested = process.env.npm_lifecycle_event === 'test:db'
if (requested) config()
const enabled =
  requested &&
  ['development', 'test'].includes(process.env.APP_DATABASE_ENV ?? '') &&
  Boolean(process.env.DATABASE_URL && process.env.DIRECT_URL) &&
  !process.env.VERCEL_ENV
if (requested && !enabled) throw new Error('Isolated development/test database required')

describe.skipIf(!enabled)('RUN-41 durable outbox on PostgreSQL and local provider HTTP', () => {
  let prisma: PrismaClient
  const prefix = `run41-${randomUUID()}`
  const oldVersion = process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION
  const oldKey = process.env.CREDENTIAL_ENCRYPTION_KEY_V1
  const cleanup: (() => Promise<void>)[] = []
  beforeAll(async () => {
    process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION = '1'
    process.env.CREDENTIAL_ENCRYPTION_KEY_V1 = Buffer.alloc(32, 41).toString('base64')
    prisma = await getPrismaClient()
  })
  afterEach(async () => {
    for (const close of cleanup.splice(0)) await close()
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

  async function setup(options: { timeoutMs?: number } = {}) {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-${randomUUID()}` } })
    const otherUser = await prisma.user.create({
      data: { authSubject: `${prefix}-${randomUUID()}`, role: 'ADMIN' },
    })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const other = getOwnerContext({ id: otherUser.id, role: 'ADMIN', email: null })
    const source = approvedPublicationFixture(user.id)
    const reader: ApprovedWorkoutReader = async (tx, context, workoutId) => {
      // Synthetic stand-in for RUN-33 only; exercise the supplied real transaction.
      await tx.user.findUniqueOrThrow({ where: { id: context.userId }, select: { id: true } })
      return workoutId === source.localWorkoutId ? structuredClone(source) : null
    }
    const provider = await publicationProviderFixture()
    cleanup.push(provider.close)
    const service = createIntervalsPublicationService(reader, {
      fetcher: provider.fetcher,
      ...options,
    })
    const key = `synthetic-${randomUUID()}`
    await saveProviderApiKey(owner, 'INTERVALS', key)
    const queue = (expectedPublishRevision = 0) =>
      service.queue(owner, {
        localWorkoutId: source.localWorkoutId,
        expectedRevisionId: source.revisionId,
        expectedPublishRevision,
      })
    const dispatch = (row: { id: string; publishRevision: number }) =>
      service.dispatch(owner, { publicationId: row.id, publishRevision: row.publishRevision })
    return { user, owner, other, otherUser, source, provider, service, queue, dispatch, key }
  }

  it('serializes repeated Publish/Update/Reschedule/Cancel with one event per owner/workout', async () => {
    const ctx = await setup()
    const before = JSON.stringify(ctx.source)
    const queued = await Promise.all([ctx.queue(), ctx.queue(), ctx.queue()])
    expect(new Set(queued.map((row) => row.id)).size).toBe(1)
    expect(await ctx.dispatch(queued[0])).toMatchObject({
      status: 'SUCCESS',
      attemptCount: 1,
      watch: 'UNVERIFIED',
      garminConnect: 'UNVERIFIED',
    })
    expect(await ctx.dispatch(queued[0])).toMatchObject({ status: 'SUCCESS', attemptCount: 1 })
    const remoteId = (await ctx.service.list(ctx.owner))[0].remoteEventId
    expect(JSON.stringify(ctx.source)).toBe(before)
    ctx.source.revisionId = randomUUID()
    ctx.source.workout.name = 'Updated synthetic run'
    const update = await ctx.queue(1)
    expect(update).toMatchObject({ operation: 'UPDATE', publishRevision: 2 })
    expect(await ctx.dispatch(update)).toMatchObject({
      status: 'SUCCESS',
      remoteEventId: remoteId,
    })
    ctx.source.revisionId = randomUUID()
    ctx.source.schedule.localDate = '2027-03-22'
    const reschedule = await ctx.queue(2)
    expect(reschedule.operation).toBe('RESCHEDULE')
    expect(await ctx.dispatch(reschedule)).toMatchObject({
      status: 'SUCCESS',
      remoteEventId: remoteId,
    })
    expect(await ctx.dispatch(reschedule)).toMatchObject({
      status: 'SUCCESS',
      remoteEventId: remoteId,
    })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
    ctx.source.revisionId = randomUUID()
    ctx.source.cancelled = true
    const cancel = await ctx.queue(3)
    expect(cancel.operation).toBe('CANCEL')
    expect(await ctx.dispatch(cancel)).toMatchObject({ status: 'SUCCESS' })
    await ctx.dispatch(cancel)
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(0)
    const attempts = await prisma.workoutPublicationAttempt.findMany({
      where: { userId: ctx.user.id },
    })
    expect(attempts).toHaveLength(4)
    expect(attempts.every((attempt) => attempt.finishedAt !== null)).toBe(true)
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(3)
    const confirmed = await prisma.workoutPublication.findUniqueOrThrow({
      where: { id: cancel.id },
    })
    expect(publicationPayloadSchema.parse(confirmed.lastConfirmedPayload).cancelled).toBe(true)
  })

  it('backfills only settled receipts and leaves unknown legacy outcomes nullable', async () => {
    const migration = await readFile(
      'prisma/migrations/20261116020000_publication_confirmed_baseline/migration.sql',
      'utf8',
    )
    await prisma.$transaction(async (tx) => {
      // A temporary table shadows the production name only in this transaction.
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE workout_publications (status TEXT, payload JSONB, pending_write JSONB, lease_token UUID) ON COMMIT DROP',
      )
      for (const status of [
        'PUBLISHED',
        'CANCELLED',
        'UNCERTAIN',
        'FAILED',
        'RUNNING',
        'QUEUED',
        'SUPERSEDED',
      ])
        await tx.$executeRaw`INSERT INTO workout_publications (status, payload) VALUES (${status}, '{"synthetic":"baseline"}'::jsonb)`
      for (const statement of migration.split(';').filter((part) => part.trim()))
        await tx.$executeRawUnsafe(statement)
      const rows = await tx.$queryRaw<
        { status: string; confirmed: unknown }[]
      >`SELECT status, last_confirmed_payload AS confirmed FROM workout_publications`
      for (const row of rows)
        expect(row.confirmed).toEqual(
          ['PUBLISHED', 'CANCELLED'].includes(row.status) ? { synthetic: 'baseline' } : null,
        )
    })
  })

  it('migrates old publication and attempt states without losing unresolved writes', async () => {
    const migration = await readFile(
      'prisma/migrations/20261220090000_plan_and_publication/migration.sql',
      'utf8',
    )
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE workout_publications (
        id text, provider text, publish_revision int, attempt_count int, operation text,
        status text, payload_hash text, remote_event_id int, lease_token uuid,
        lease_expires_at timestamptz, pending_write jsonb, error_code text,
        CONSTRAINT workout_publication_bounds_check CHECK (true)
      ) ON COMMIT DROP`)
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE workout_publication_attempts (
        id text, publish_revision int, payload_hash text, status text, error_code text,
        finished_at timestamptz,
        CONSTRAINT workout_publication_attempt_bounds_check CHECK (true)
      ) ON COMMIT DROP`)
      for (const status of [
        'QUEUED',
        'RUNNING',
        'PUBLISHED',
        'CANCELLED',
        'FAILED',
        'UNCERTAIN',
        'SUPERSEDED',
      ]) {
        await tx.$executeRaw`INSERT INTO workout_publications
          (id, provider, publish_revision, attempt_count, operation, status, payload_hash, lease_token, lease_expires_at, error_code)
          VALUES (${status}, 'INTERVALS', 1, 1, ${status === 'CANCELLED' ? 'CANCEL' : 'CREATE'}, ${status}, ${'a'.repeat(64)},
            ${status === 'RUNNING' ? randomUUID() : null}::uuid, ${status === 'RUNNING' ? new Date() : null},
            ${status === 'SUPERSEDED' ? 'STALE_BASELINE_VERIFIED' : null})`
      }
      for (const status of [
        'RUNNING',
        'PUBLISHED',
        'CANCELLED',
        'FAILED',
        'UNCERTAIN',
        'SUPERSEDED',
        'INTERRUPTED',
      ]) {
        await tx.$executeRaw`INSERT INTO workout_publication_attempts (id, publish_revision, payload_hash, status, finished_at)
          VALUES (${status}, 1, ${'a'.repeat(64)}, ${status}, ${status === 'RUNNING' ? null : new Date()})`
      }
      // Prisma owns the surrounding transaction; do not execute the file's boundaries.
      const statements = migration
        .split('-- END PUBLICATION STATUS MIGRATION')[0]
        .replace(/^BEGIN;$/m, '')
        .split(';')
      for (const statement of statements.filter((part) => part.trim()))
        await tx.$executeRawUnsafe(statement)
      const rows = await tx.$queryRaw<
        { id: string; status: string; pending_write: unknown; error_code: string | null }[]
      >`
        SELECT id, status, pending_write, error_code FROM workout_publications`
      const byId = new Map(rows.map((row) => [row.id, row]))
      expect(byId.get('QUEUED')?.status).toBe('PENDING')
      expect(byId.get('RUNNING')?.status).toBe('RUNNING')
      expect(byId.get('PUBLISHED')?.status).toBe('SUCCESS')
      expect(byId.get('CANCELLED')?.status).toBe('SUCCESS')
      expect(byId.get('UNCERTAIN')).toMatchObject({
        status: 'FAILED',
        pending_write: { kind: 'LEGACY' },
      })
      expect(byId.get('SUPERSEDED')).toMatchObject({
        status: 'FAILED',
        error_code: 'OBSOLETE_BASELINE_VERIFIED',
      })
      const attempts = await tx.$queryRaw<
        { id: string; status: string }[]
      >`SELECT id, status FROM workout_publication_attempts`
      expect(attempts.find((row) => row.id === 'INTERRUPTED')?.status).toBe('FAILED')
      expect(
        attempts.every((row) => ['PENDING', 'RUNNING', 'SUCCESS', 'FAILED'].includes(row.status)),
      ).toBe(true)
      await tx.$executeRawUnsafe('SAVEPOINT reject_old_status')
      await expect(
        tx.$executeRaw`UPDATE workout_publications SET status = 'UNCERTAIN' WHERE id = 'FAILED'`,
      ).rejects.toThrow()
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT reject_old_status')
    })
  })

  it('retains confirmed payload through queue and failed dispatch, advancing it only after successful reconciliation', async () => {
    const ctx = await setup()
    const initial = await ctx.queue()
    await ctx.dispatch(initial)
    const before = await prisma.workoutPublication.findUniqueOrThrow({ where: { id: initial.id } })
    const baseline = publicationPayloadSchema.parse(before.lastConfirmedPayload)
    ctx.source.revisionId = randomUUID()
    ctx.source.schedule.localDate = '2027-03-23'
    const queued = await ctx.queue(1)
    expect(
      (await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } }))
        .lastConfirmedPayload,
    ).toEqual(baseline)
    ctx.provider.control.failReads = true
    await ctx.dispatch(queued)
    expect(
      (await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } }))
        .lastConfirmedPayload,
    ).toEqual(baseline)
    ctx.provider.control.failReads = false
    ctx.provider.control.loseWriteResponse = true
    await ctx.dispatch(queued)
    expect(
      (await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } }))
        .lastConfirmedPayload,
    ).toEqual(baseline)
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
    expect(
      publicationPayloadSchema.parse(
        (await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } }))
          .lastConfirmedPayload,
      ).schedule.localDate,
    ).toBe('2027-03-23')
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(2)
  })

  it('recovers a committed create whose response was lost without issuing a second create', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.loseWriteResponse = true
    const failed = await ctx.dispatch(queued)
    expect(failed).toMatchObject({
      status: 'FAILED',
      remoteEventId: null,
      errorCode: 'PROVIDER_UNAVAILABLE',
    })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
    expect(await ctx.queue()).toMatchObject({ id: queued.id, status: 'FAILED' })
    const recovered = await ctx.dispatch(queued)
    expect(recovered).toMatchObject({ status: 'SUCCESS', attemptCount: 2 })
    expect(recovered.remoteEventId).not.toBeNull()
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect(
      (await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } })).payloadHash,
    ).toMatch(/^[0-9a-f]{64}$/)
  })

  it('checks an uncertain pre-write outcome without sending a workout', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.failReads = true
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
    await prisma.workoutPublication.update({
      where: { id: queued.id },
      data: { status: 'FAILED' },
    })
    ctx.provider.control.failReads = false
    const checked = await ctx.service.dispatch(ctx.owner, {
      publicationId: queued.id,
      publishRevision: queued.publishRevision,
      reconcileOnly: true,
    })
    expect(checked).toMatchObject({ status: 'FAILED', errorCode: 'RECOVERY_REQUIRED' })
    expect(ctx.provider.calls.filter((call) => call.method !== 'GET')).toHaveLength(0)
    await expect(
      ctx.service.dispatch(ctx.other, {
        publicationId: queued.id,
        publishRevision: queued.publishRevision,
        reconcileOnly: true,
      }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
  })

  it.each([false, true])(
    'records confirmed absence for a superseded unstarted intent (already superseded: %s)',
    async (alreadySuperseded) => {
      const ctx = await setup()
      const queued = await ctx.queue()
      ctx.provider.control.failReads = true
      expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
      expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
      ctx.source.workout.name = 'Changed before publication'
      ctx.provider.control.failReads = false
      if (alreadySuperseded) {
        await prisma.workoutPublication.update({
          where: { id: queued.id },
          data: { status: 'FAILED' },
        })
      }
      expect(
        await ctx.service.dispatch(ctx.owner, {
          publicationId: queued.id,
          publishRevision: queued.publishRevision,
          reconcileOnly: true,
        }),
      ).toMatchObject({ status: 'FAILED' })
      const receipt = await prisma.workoutPublication.findUniqueOrThrow({
        where: { id: queued.id },
      })
      expect(receipt).toMatchObject({
        pendingWrite: null,
        leaseToken: null,
        remoteEventId: null,
        lastConfirmedPayload: {
          localWorkoutId: ctx.source.localWorkoutId,
          cancelled: true,
          workout: { name: 'Synthetic easy run' },
        },
      })
      expect(ctx.provider.calls.filter((call) => call.method !== 'GET')).toHaveLength(0)
    },
  )

  it('verifies a still-present older baseline before retiring a superseded update', async () => {
    const ctx = await setup()
    const initial = await ctx.queue()
    expect(await ctx.dispatch(initial)).toMatchObject({ status: 'SUCCESS' })
    ctx.source.workout.name = 'Unsent update'
    const update = await ctx.queue(1)
    ctx.provider.control.failReads = true
    expect(await ctx.dispatch(update)).toMatchObject({ status: 'FAILED' })
    ctx.source.workout.name = 'Current workout'
    ctx.provider.control.failReads = false
    expect(
      await ctx.service.dispatch(ctx.owner, {
        publicationId: update.id,
        publishRevision: update.publishRevision,
        reconcileOnly: true,
      }),
    ).toMatchObject({ status: 'FAILED', errorCode: 'OBSOLETE_BASELINE_VERIFIED' })
    const receipt = await prisma.workoutPublication.findUniqueOrThrow({ where: { id: update.id } })
    expect(receipt).toMatchObject({
      pendingWrite: null,
      leaseToken: null,
      lastConfirmedPayload: { workout: { name: 'Synthetic easy run' } },
    })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('publishes a restored intent after its earlier superseded attempt was confirmed absent', async () => {
    const ctx = await setup()
    const originalName = ctx.source.workout.name
    const first = await ctx.queue()
    ctx.provider.control.failReads = true
    expect(await ctx.dispatch(first)).toMatchObject({ status: 'FAILED' })
    expect(await ctx.dispatch(first)).toMatchObject({ status: 'FAILED' })
    ctx.source.workout.name = 'Temporary change'
    ctx.provider.control.failReads = false
    expect(
      await ctx.service.dispatch(ctx.owner, {
        publicationId: first.id,
        publishRevision: first.publishRevision,
        reconcileOnly: true,
      }),
    ).toMatchObject({ status: 'FAILED' })
    ctx.source.workout.name = originalName
    const restored = await ctx.queue(1)
    expect(restored).toMatchObject({ id: first.id, status: 'PENDING', publishRevision: 2 })
    expect(await ctx.dispatch(restored)).toMatchObject({ status: 'SUCCESS', publishRevision: 2 })
    expect(await ctx.queue(1)).toMatchObject({
      id: restored.id,
      status: 'SUCCESS',
      publishRevision: 2,
    })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('rejects a payload that changed after review before queueing', async () => {
    const ctx = await setup()
    const { userId, ...payload } = ctx.source
    expect(userId).toBe(ctx.owner.userId)
    const expectedPayloadHash = publicationPayloadHash(payload)
    ctx.source.workout.name = 'Changed after review'
    await expect(
      ctx.service.queue(ctx.owner, {
        localWorkoutId: ctx.source.localWorkoutId,
        expectedRevisionId: ctx.source.revisionId,
        expectedPublishRevision: 0,
        expectedPayloadHash,
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' })
    expect(await prisma.workoutPublication.count({ where: { userId: ctx.user.id } })).toBe(0)
    expect(ctx.provider.calls).toHaveLength(0)
  })

  it('rejects a concurrently created or uncertain receipt before dispatch', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    const command = {
      localWorkoutId: ctx.source.localWorkoutId,
      expectedRevisionId: ctx.source.revisionId,
      expectedPublishRevision: 0,
      expectedStatus: null,
    }
    await expect(ctx.service.queue(ctx.owner, command)).rejects.toMatchObject({
      code: 'STALE_REVISION',
    })
    await prisma.workoutPublication.update({
      where: { id: queued.id },
      data: { status: 'FAILED', pendingWrite: { kind: 'LEGACY' } },
    })
    await expect(
      ctx.service.queue(ctx.owner, {
        ...command,
        expectedPublishRevision: queued.publishRevision,
        expectedStatus: 'PENDING',
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' })
    expect(ctx.provider.calls).toHaveLength(0)
  })

  it('does not resend an ambiguous write during a status check', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.loseWriteResponse = true
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
    ctx.provider.control.failReads = true
    const checked = await ctx.service.dispatch(ctx.owner, {
      publicationId: queued.id,
      publishRevision: queued.publishRevision,
      reconcileOnly: true,
    })
    expect(checked.status).toBe('FAILED')
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('retains local approval and queued intent through offline/disconnected failures and explicit retry', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    const before = JSON.stringify(ctx.source)
    await disconnectProvider(ctx.owner, 'INTERVALS')
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
    expect(ctx.provider.calls).toHaveLength(0)
    expect(JSON.stringify(ctx.source)).toBe(before)
    await saveProviderApiKey(ctx.owner, 'INTERVALS', ctx.key)
    ctx.provider.control.failReads = true
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
    ctx.provider.control.failReads = false
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
    expect(JSON.stringify(ctx.source)).toBe(before)
  })

  it('recovers an interrupted expired lease and durably closes its unfinished attempt', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    const row = await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } })
    const payload = publicationPayloadSchema.parse(row.payload)
    const writeToken = randomUUID()
    const remote = await intervalsPublicationClient(ctx.key, {
      fetcher: ctx.provider.fetcher,
    }).upsert({
      ...publicationMapping(payload, row.externalId).event,
      tags: [publicationWriteTag(writeToken)],
    })
    const token = randomUUID()
    await prisma.workoutPublication.update({
      where: { id: row.id },
      data: {
        status: 'RUNNING',
        remoteAthleteId: ctx.key,
        attemptCount: 1,
        leaseToken: token,
        leaseExpiresAt: new Date(0),
        pendingWrite: { kind: 'UPSERT', token: writeToken },
        attempts: {
          create: {
            id: token,
            publishRevision: 1,
            payloadHash: row.payloadHash,
            status: 'RUNNING',
          },
        },
      },
    })
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'SUCCESS',
      remoteEventId: remote.id,
      attemptCount: 2,
    })
    expect(
      await prisma.workoutPublicationAttempt.findUnique({ where: { id: token } }),
    ).toMatchObject({ status: 'FAILED', errorCode: 'RECOVERY_REQUIRED' })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('rejects stale revisions, forged owner contexts, other users and client approval data', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    await expect(
      ctx.service.queue(ctx.owner, {
        localWorkoutId: ctx.source.localWorkoutId,
        expectedRevisionId: randomUUID(),
        expectedPublishRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' })
    await expect(
      ctx.service.queue(ctx.other, {
        localWorkoutId: ctx.source.localWorkoutId,
        expectedRevisionId: ctx.source.revisionId,
        expectedPublishRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'NOT_APPROVED' })
    await expect(
      ctx.service.dispatch(ctx.other, { publicationId: queued.id, publishRevision: 1 }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(ctx.service.list({ userId: ctx.user.id })).rejects.toBeInstanceOf(
      InvalidOwnerContextError,
    )
    await expect(
      ctx.service.queue(ctx.owner, {
        localWorkoutId: ctx.source.localWorkoutId,
        expectedRevisionId: ctx.source.revisionId,
        expectedPublishRevision: 0,
        approved: true,
        workout: ctx.source.workout,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await ctx.service.list(ctx.other)).toEqual([])
    expect(ctx.provider.calls).toHaveLength(0)
    await expect(
      prisma.workoutPublicationAttempt.create({
        data: {
          id: randomUUID(),
          userId: ctx.otherUser.id,
          publicationId: queued.id,
          publishRevision: 1,
          payloadHash: 'a'.repeat(64),
          status: 'RUNNING',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' })
  })

  it('blocks concurrent dispatch and prevents a newer intent overtaking an uncertain effect', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    let release: (() => void) | undefined
    let started: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      started = resolve
    })
    ctx.provider.control.beforeWrite = async () => {
      started?.()
      await gate
    }
    const running = ctx.dispatch(queued)
    await entered
    try {
      await expect(ctx.dispatch(queued)).rejects.toMatchObject({ code: 'BUSY' })
      ctx.source.revisionId = randomUUID()
      await expect(ctx.queue(1)).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
    } finally {
      release?.()
    }
    expect(await running).toMatchObject({ status: 'FAILED', errorCode: 'OBSOLETE_INTENT' })
    const next = await ctx.queue(1)
    await expect(ctx.dispatch(queued)).rejects.toMatchObject({ code: 'STALE_REVISION' })
    expect(next.publishRevision).toBe(2)
  })

  it('supersedes stale interrupted intent by reconciliation without publishing the old revision', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    const oldWorkoutName = ctx.source.workout.name
    ctx.provider.control.loseWriteResponse = true
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
    ctx.source.revisionId = randomUUID()
    ctx.source.workout.name = 'Current approved run'
    await expect(ctx.queue(1)).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'OBSOLETE_INTENT',
    })
    const reconciled = await prisma.workoutPublication.findUniqueOrThrow({
      where: { id: queued.id },
    })
    expect(publicationPayloadSchema.parse(reconciled.lastConfirmedPayload).workout.name).toBe(
      oldWorkoutName,
    )
    const next = await ctx.queue(1)
    expect(await ctx.dispatch(next)).toMatchObject({ status: 'SUCCESS' })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(2)
  })

  it('binds retries to the original athlete but permits same-athlete credential rotation', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.loseWriteResponse = true
    await ctx.dispatch(queued)
    const replacementKey = `replacement-${randomUUID()}`
    await saveProviderApiKey(ctx.owner, 'INTERVALS', replacementKey)
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'ACCOUNT_CHANGED',
    })
    expect(ctx.provider.events.get(replacementKey)?.size ?? 0).toBe(0)
    ctx.provider.control.accountOverride = ctx.key
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('accepts the acknowledged workout without downloading FIT', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.invalidExport = true
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'SUCCESS',
      errorCode: null,
    })
    expect(ctx.provider.calls.some((call) => call.path.endsWith('/download.fit'))).toBe(false)
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS', errorCode: null })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('publishes when subsequent provider reads are unavailable', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.afterWrite = () => {
      ctx.provider.control.failReads = true
    }
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'SUCCESS',
      errorCode: null,
    })
    ctx.provider.control.failReads = false
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS', errorCode: null })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('accepts a matching acknowledged event even when the response omits write tags', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.omitWriteResponseTags = true
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS', errorCode: null })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('does not report success when the acknowledged event has a different prescription', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.afterWrite = () => {
      const event = [...(ctx.provider.events.get(ctx.key)?.values() ?? [])][0]
      if (event) event.description = 'Different workout'
    }
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'REMOTE_CONFLICT',
    })
  })

  it('publishes without requiring a FIT download', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.unavailableExport = true
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'SUCCESS',
      errorCode: null,
      watch: 'UNVERIFIED',
    })
    const saved = await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } })
    expect(saved.pendingWrite).toBeNull()
    expect(saved.lastConfirmedPayload).not.toBeNull()
    ctx.provider.control.unavailableExport = false
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'SUCCESS',
      errorCode: null,
    })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('does not resend after a lost response when FIT is unavailable', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.loseWriteResponse = true
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
    ctx.provider.control.unavailableExport = true
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'SUCCESS',
      errorCode: null,
    })
    ctx.provider.control.unavailableExport = false
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
  })

  it('recovers a legacy unverified export without sending the workout again', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
    await prisma.workoutPublication.update({
      where: { id: queued.id },
      data: { status: 'FAILED', errorCode: 'EXPORT_UNVERIFIED' },
    })
    ctx.provider.control.unavailableExport = true
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'SUCCESS',
      errorCode: null,
    })
    ctx.provider.control.unavailableExport = false
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('keeps two owners independent even when they connect the same provider athlete', async () => {
    const ctx = await setup()
    await saveProviderApiKey(ctx.other, 'INTERVALS', ctx.key)
    const otherSource: ApprovedPublicationWorkout = {
      ...approvedPublicationFixture(ctx.otherUser.id),
      localWorkoutId: ctx.source.localWorkoutId,
    }
    const otherService = createIntervalsPublicationService(async () => otherSource, {
      fetcher: ctx.provider.fetcher,
    })
    const own = await ctx.queue()
    const theirs = await otherService.queue(ctx.other, {
      localWorkoutId: otherSource.localWorkoutId,
      expectedRevisionId: otherSource.revisionId,
      expectedPublishRevision: 0,
    })
    await ctx.dispatch(own)
    await otherService.dispatch(ctx.other, { publicationId: theirs.id, publishRevision: 1 })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(2)
    expect(await ctx.service.list(ctx.owner)).toHaveLength(1)
    expect(await ctx.service.list(ctx.other)).toHaveLength(1)
  })

  it('fails closed when the source is missing, locked or unapproved', async () => {
    const ctx = await setup()
    ctx.source.locked = true
    await expect(ctx.queue()).rejects.toMatchObject({ code: 'NOT_APPROVED' })
    const service = createIntervalsPublicationService(async () => null)
    await expect(
      service.queue(ctx.owner, {
        localWorkoutId: ctx.source.localWorkoutId,
        expectedRevisionId: ctx.source.revisionId,
        expectedPublishRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'NOT_APPROVED' })
    expect(ctx.provider.calls).toHaveLength(0)
  })

  it.each(['UPDATE', 'RESCHEDULE', 'CANCEL'] as const)(
    'reconciles a lost %s response without repeating the external effect',
    async (operation) => {
      const ctx = await setup()
      const first = await ctx.queue()
      const original = await ctx.dispatch(first)
      ctx.source.revisionId = randomUUID()
      if (operation === 'UPDATE') ctx.source.workout.name = 'New approved title'
      if (operation === 'RESCHEDULE') ctx.source.schedule.localDate = '2027-03-23'
      if (operation === 'CANCEL') ctx.source.cancelled = true
      const next = await ctx.queue(1)
      expect(next.operation).toBe(operation)
      ctx.provider.control.loseWriteResponse = true
      expect(await ctx.dispatch(next)).toMatchObject({ status: 'FAILED' })
      const writesBeforeRetry = ctx.provider.calls.filter((call) => call.method !== 'GET').length
      expect(await ctx.dispatch(next)).toMatchObject({
        status: operation === 'CANCEL' ? 'SUCCESS' : 'SUCCESS',
        remoteEventId: original.remoteEventId,
      })
      expect(ctx.provider.calls.filter((call) => call.method !== 'GET')).toHaveLength(
        writesBeforeRetry,
      )
      expect(ctx.provider.events.get(ctx.key)?.size).toBe(operation === 'CANCEL' ? 0 : 1)
    },
  )

  it('does not acknowledge an in-flight effect after its credentials were replaced', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.beforeWrite = async () => {
      await saveProviderApiKey(ctx.owner, 'INTERVALS', `replacement-${randomUUID()}`)
    }
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'PROVIDER_UNAVAILABLE',
    })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'ACCOUNT_CHANGED',
    })
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('reuses owner-bound Run pace preflight and verifies absolute pace targets before publication', async () => {
    const ctx = await setup()
    ctx.source.workout.steps = [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 600 },
        target: { type: 'pace', minSecondsPerKm: 300, maxSecondsPerKm: 330 },
      },
    ]
    ctx.provider.control.paceExport = true
    const queued = await ctx.queue()
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS', watch: 'UNVERIFIED' })
    expect(
      ctx.provider.calls.some((call) => call.path === '/sport-settings' && call.method === 'GET'),
    ).toBe(true)
    expect(
      ctx.provider.calls.some(
        (call) => call.path.startsWith('/sport-settings') && call.method !== 'GET',
      ),
    ).toBe(false)
  })

  it('pauses before settings/calendar writes until consent and preserves the idempotent outbox', async () => {
    const ctx = await setup()
    ctx.source.workout.steps = [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 600 },
        target: { type: 'pace', minSecondsPerKm: 300, maxSecondsPerKm: 330 },
      },
    ]
    ctx.provider.control.paceExport = true
    ctx.provider.control.runSettings.threshold_pace = null
    ctx.provider.control.runSettings.pace_zones = null
    const queued = await ctx.queue()
    const confirmation = await ctx.dispatch(queued).catch((error: unknown) => {
      if (!(error instanceof IntervalsPaceConsentRequiredError)) throw error
      return error.confirmation
    })
    if (!('token' in confirmation)) throw new Error('Expected settings consent')
    expect(ctx.provider.calls.every((call) => call.method === 'GET')).toBe(true)
    expect(ctx.provider.control.runSettings.threshold_pace).toBeNull()
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(0)
    expect(await ctx.service.list(ctx.owner)).toEqual([
      expect.objectContaining({
        status: 'FAILED',
        publishedAt: null,
        errorCode: 'CONFIGURATION_CONFIRMATION_REQUIRED',
      }),
    ])
    await expect(
      ctx.service.dispatch(ctx.other, {
        publicationId: queued.id,
        publishRevision: 1,
        paceConsent: confirmation,
      }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    // Declining here requires no request; the provider remains unchanged.
    const result = await ctx.service.dispatch(ctx.owner, {
      publicationId: queued.id,
      publishRevision: 1,
      paceConsent: confirmation,
    })
    expect(result).toMatchObject({ status: 'SUCCESS', watch: 'UNVERIFIED', publishRevision: 1 })
    expect(
      ctx.provider.calls.filter(
        (call) => call.method === 'PUT' && call.path.startsWith('/sport-settings'),
      ),
    ).toHaveLength(1)
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
    await ctx.dispatch(queued)
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
  })

  it('keeps consent retryable for an existing remote workout after repeated declines', async () => {
    const ctx = await setup()
    const initial = await ctx.queue()
    expect(await ctx.dispatch(initial)).toMatchObject({ status: 'SUCCESS' })
    ctx.source.revisionId = randomUUID()
    ctx.source.workout.steps = [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 600 },
        target: { type: 'pace', minSecondsPerKm: 300, maxSecondsPerKm: 330 },
      },
    ]
    ctx.provider.control.paceExport = true
    ctx.provider.control.runSettings.threshold_pace = null
    ctx.provider.control.runSettings.pace_zones = null
    const update = await ctx.queue(1)
    const writesBefore = ctx.provider.calls.filter((call) => call.method !== 'GET').length
    let consent: IntervalsPaceConsentRequiredError['confirmation'] | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      const error = await ctx.dispatch(update).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(IntervalsPaceConsentRequiredError)
      if (!(error instanceof IntervalsPaceConsentRequiredError)) throw error
      consent = error.confirmation
      expect((await ctx.service.list(ctx.owner))[0]).toMatchObject({
        status: 'FAILED',
        errorCode: 'CONFIGURATION_CONFIRMATION_REQUIRED',
      })
      expect(ctx.provider.calls.filter((call) => call.method !== 'GET')).toHaveLength(writesBefore)
    }
    expect(consent).toBeDefined()
    const result = await ctx.service.dispatch(ctx.owner, {
      publicationId: update.id,
      publishRevision: update.publishRevision,
      paceConsent: consent,
    })
    expect(result).toMatchObject({ status: 'SUCCESS', operation: 'UPDATE' })
  })

  it('preserves incompatible settings and reports the actionable preflight failure without publishing', async () => {
    const ctx = await setup()
    ctx.source.workout.steps = [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 600 },
        target: { type: 'pace', minSecondsPerKm: 300, maxSecondsPerKm: 330 },
      },
    ]
    ctx.provider.control.runSettings.pace_zones = [100, 80]
    expect(await ctx.dispatch(await ctx.queue())).toMatchObject({
      status: 'FAILED',
      publishedAt: null,
      errorCode: 'CONFIGURATION_CONFLICT',
    })
    expect(ctx.provider.control.runSettings.pace_zones).toEqual([100, 80])
    expect(ctx.provider.calls.every((call) => call.method === 'GET')).toBe(true)
  })

  it('can cancel an existing event without converting a tombstone definition to provider format', async () => {
    const ctx = await setup()
    await ctx.dispatch(await ctx.queue())
    ctx.source.revisionId = randomUUID()
    ctx.source.cancelled = true
    ctx.source.workout.sport = 'CYCLING'
    expect(await ctx.dispatch(await ctx.queue(1))).toMatchObject({ status: 'SUCCESS' })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(0)
  })

  it('cancels the recreated event after its create response was lost and a newer cancellation was approved', async () => {
    const ctx = await setup()
    const first = await ctx.dispatch(await ctx.queue())
    ctx.source.revisionId = randomUUID()
    ctx.source.cancelled = true
    expect(await ctx.dispatch(await ctx.queue(1))).toMatchObject({ status: 'SUCCESS' })

    ctx.source.revisionId = randomUUID()
    ctx.source.cancelled = false
    const recreate = await ctx.queue(2)
    ctx.provider.control.loseWriteResponse = true
    expect(await ctx.dispatch(recreate)).toMatchObject({
      status: 'FAILED',
      remoteEventId: first.remoteEventId,
    })
    const calendar = ctx.provider.events.get(ctx.key)
    const recreatedId = [...(calendar?.values() ?? [])][0]?.id
    expect(recreatedId).toBeTypeOf('number')
    expect(recreatedId).not.toBe(first.remoteEventId)

    ctx.source.revisionId = randomUUID()
    ctx.source.cancelled = true
    expect(await ctx.dispatch(recreate)).toMatchObject({
      status: 'FAILED',
      remoteEventId: recreatedId,
    })
    const cancellation = await ctx.queue(3)
    const sourceBefore = JSON.stringify(ctx.source)
    expect(await ctx.dispatch(cancellation)).toMatchObject({
      status: 'SUCCESS',
      remoteEventId: recreatedId,
    })
    expect(calendar?.size).toBe(0)
    await ctx.dispatch(cancellation)
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(2)
    expect(ctx.provider.calls.filter((call) => call.path === '/events/bulk-delete')).toHaveLength(2)
    expect(JSON.stringify(ctx.source)).toBe(sourceBefore)
  })

  it('publishes alongside unrelated calendar workouts with nullable provider fields', async () => {
    const ctx = await setup()
    const calendar = new Map([
      [
        'unrelated',
        {
          id: 987,
          external_id: null,
          category: 'WORKOUT',
          type: 'Run',
          target: null,
          name: null,
          description: null,
          start_date_local: `${ctx.source.schedule.localDate}T00:00:00`,
        },
      ],
    ])
    ctx.provider.events.set(ctx.key, calendar)
    const sourceBefore = JSON.stringify(ctx.source)
    expect(await ctx.dispatch(await ctx.queue())).toMatchObject({
      status: 'SUCCESS',
      watch: 'UNVERIFIED',
    })
    expect(calendar.size).toBe(2)
    expect(calendar.get('unrelated')).toMatchObject({ id: 987, target: null, description: null })
    expect(JSON.stringify(ctx.source)).toBe(sourceBefore)
  })

  it('publishes valid optional undefined fields after JSONB storage and repeated queue requests', async () => {
    const ctx = await setup()
    ctx.source.workout.steps = [
      {
        type: 'step',
        name: undefined,
        termination: { type: 'time', durationSeconds: 600 },
        target: { type: 'free' },
      },
    ]
    const queued = await ctx.queue()
    const row = await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } })
    expect(row.payloadHash).toBe(
      publicationPayloadHash(publicationPayloadSchema.parse(row.payload)),
    )
    expect(await ctx.queue()).toMatchObject({ id: queued.id, publishRevision: 1 })
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS', errorCode: null })
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS', attemptCount: 1 })
  })

  it.each(['CREATE', 'UPDATE', 'RESCHEDULE', 'CANCEL'] as const)(
    'keeps newer publication blocked until a delayed timed-out %s is established',
    async (operation) => {
      const ctx = await setup({ timeoutMs: 250 })
      let publishRevision = 0
      if (operation !== 'CREATE') {
        await ctx.dispatch(await ctx.queue())
        publishRevision = 1
        ctx.source.revisionId = randomUUID()
        if (operation === 'UPDATE') ctx.source.workout.name = 'Intermediate update'
        if (operation === 'RESCHEDULE') ctx.source.schedule.localDate = '2027-03-22'
        if (operation === 'CANCEL') ctx.source.cancelled = true
      }
      const queued = await ctx.queue(publishRevision)
      let release: (() => void) | undefined
      let entered: (() => void) | undefined
      let committed: (() => void) | undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const writeEntered = new Promise<void>((resolve) => {
        entered = resolve
      })
      const writeCommitted = new Promise<void>((resolve) => {
        committed = resolve
      })
      ctx.provider.control.beforeWrite = async () => {
        entered?.()
        await gate
      }
      ctx.provider.control.afterWrite = () => committed?.()
      const running = ctx.dispatch(queued)
      try {
        await writeEntered
        expect(await running).toMatchObject({ status: 'FAILED' })
        const unresolved = await prisma.workoutPublication.findUniqueOrThrow({
          where: { id: queued.id },
        })
        expect(unresolved.pendingWrite).not.toBeNull()
        ctx.source.revisionId = randomUUID()
        ctx.source.cancelled = false
        ctx.source.workout.name = 'Latest approved workout'
        const newerPayload = JSON.stringify(ctx.source)
        const writes = ctx.provider.calls.filter((call) => call.method !== 'GET').length
        expect(await ctx.dispatch(queued)).toMatchObject({
          status: 'FAILED',
          errorCode: 'RECOVERY_REQUIRED',
        })
        await expect(ctx.queue(publishRevision + 1)).rejects.toMatchObject({
          code: 'RECOVERY_REQUIRED',
        })
        expect(ctx.provider.calls.filter((call) => call.method !== 'GET')).toHaveLength(writes)
        release?.()
        await writeCommitted
        ctx.provider.control.beforeWrite = undefined
        ctx.provider.control.afterWrite = undefined
        expect(await ctx.dispatch(queued)).toMatchObject({ status: 'FAILED' })
        const reconciled = await prisma.workoutPublication.findUniqueOrThrow({
          where: { id: queued.id },
        })
        expect(reconciled.pendingWrite).toBeNull()
        const latest = await ctx.queue(publishRevision + 1)
        expect(await ctx.dispatch(latest)).toMatchObject({ status: 'SUCCESS' })
        const remote = [...(ctx.provider.events.get(ctx.key)?.values() ?? [])]
        expect(remote).toHaveLength(1)
        expect(remote[0]).toMatchObject({
          name: ctx.source.workout.name,
          start_date_local: `${ctx.source.schedule.localDate}T00:00:00`,
        })
        expect(JSON.stringify(ctx.source)).toBe(newerPayload)
      } finally {
        release?.()
        await running
      }
    },
  )

  it('does not issue a second upsert when unchanged approval is retried before a timed-out write commits', async () => {
    const ctx = await setup({ timeoutMs: 250 })
    const queued = await ctx.queue()
    let release: (() => void) | undefined
    let committed: (() => void) | undefined
    let entered: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const writeEntered = new Promise<void>((resolve) => {
      entered = resolve
    })
    const writeCommitted = new Promise<void>((resolve) => {
      committed = resolve
    })
    ctx.provider.control.beforeWrite = async () => {
      entered?.()
      await gate
    }
    ctx.provider.control.afterWrite = () => committed?.()
    const running = ctx.dispatch(queued)
    try {
      await writeEntered
      expect(await running).toMatchObject({ status: 'FAILED' })
      expect(await ctx.dispatch(queued)).toMatchObject({
        status: 'FAILED',
        errorCode: 'RECOVERY_REQUIRED',
      })
      expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
      release?.()
      await writeCommitted
      ctx.provider.control.beforeWrite = undefined
      expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
      expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    } finally {
      release?.()
      await running
    }
  })

  it('does not resolve a pending upsert from an identical prescription bearing an older marker', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    await ctx.dispatch(queued)
    const pending = { kind: 'UPSERT', token: randomUUID() }
    await prisma.workoutPublication.update({
      where: { id: queued.id },
      data: { status: 'FAILED', pendingWrite: pending },
    })
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'RECOVERY_REQUIRED',
    })
    const stored = await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } })
    expect(stored.pendingWrite).toEqual(pending)
    expect(ctx.provider.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('keeps pre-marker legacy uncertainty blocked instead of guessing its outcome', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    await prisma.workoutPublication.update({
      where: { id: queued.id },
      data: { status: 'FAILED', pendingWrite: { kind: 'LEGACY' } },
    })
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'RECOVERY_REQUIRED',
    })
    ctx.source.revisionId = randomUUID()
    await expect(ctx.queue(1)).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
    expect(ctx.provider.calls.every((call) => call.method === 'GET')).toBe(true)
  })

  it('allows manual retry after an explicit rejected calendar write without leaving an unresolved marker', async () => {
    const ctx = await setup()
    const queued = await ctx.queue()
    ctx.provider.control.rejectNextWrite = true
    expect(await ctx.dispatch(queued)).toMatchObject({
      status: 'FAILED',
      errorCode: 'RATE_LIMITED',
    })
    expect(
      (await prisma.workoutPublication.findUniqueOrThrow({ where: { id: queued.id } }))
        .pendingWrite,
    ).toBeNull()
    expect(ctx.provider.events.get(ctx.key)?.size ?? 0).toBe(0)
    expect(await ctx.dispatch(queued)).toMatchObject({ status: 'SUCCESS' })
    expect(ctx.provider.events.get(ctx.key)?.size).toBe(1)
  })
})
