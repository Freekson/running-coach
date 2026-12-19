import 'server-only'
import { reconcileOwnerPlanCompletionsInTransaction } from '@/server/plans/automatic-completion'
import {
  readAssessmentSetup,
  readMissedAssessmentSessions,
} from '@/server/plans/assessment/preplan-history'

import { randomUUID } from 'node:crypto'
import { Prisma, type IntegrationProvider } from '@prisma/client'
import { z } from 'zod'
import type { ProviderConnectionStatus } from '@/lib/provider-connection-status'
import { getPrismaClient } from '@/server/db/client'
import { INTERVALS_PACE_REFERENCE_PREFIX } from '@/server/intervals/pace-reference'
import {
  ownerId,
  requireOwnedConnection,
  type OwnerContext,
} from '@/server/authorization/ownership'
import {
  CredentialUnavailableError,
  decryptCredential,
  encryptCredential,
} from './credential-crypto'

export const apiKeySchema = z
  .string()
  .min(8)
  .max(2048)
  .regex(/^[\x21-\x7e]+$/)

export class InvalidCredentialError extends Error {
  constructor() {
    super('Invalid provider credential')
  }
}

export class CredentialWriteConflictError extends CredentialUnavailableError {}

type ConnectionWriteVersion = { id: string; version: string }

/** Capture a short-lived server-only version before checking a replacement key remotely. */
export async function beginProviderApiKeyWrite(
  owner: OwnerContext,
  provider: IntegrationProvider,
): Promise<ConnectionWriteVersion> {
  const userId = ownerId(owner)
  const prisma = await getPrismaClient()
  return prisma.$transaction(async (tx) => {
    // Keep a credential-free row so Disconnect can invalidate even a first connection attempt.
    await tx.integrationConnection.upsert({
      where: { userId_provider: { userId, provider } },
      create: { id: randomUUID(), userId, provider, authMethod: 'API_KEY', status: 'PENDING' },
      update: {},
    })
    const rows = await tx.$queryRaw<ConnectionWriteVersion[]>`
      SELECT id, xmin::text AS version FROM integration_connections
      WHERE user_id = ${userId}::uuid AND provider::text = ${provider}
      FOR UPDATE
    `
    if (rows.length !== 1) throw new CredentialWriteConflictError()
    return rows[0]
  })
}

export class GarminAccountMismatchError extends Error {
  constructor(readonly code: 'ACCOUNT_MISMATCH' | 'ACCOUNT_ALREADY_LINKED') {
    super('Garmin account does not match the saved association')
  }
}

function publicStatus(
  connection: {
    provider: IntegrationProvider
    status: string
    lastSuccessAt: Date | null
    externalAccountId: string | null
    createdAt: Date
    updatedAt: Date
    credential: { connectionId: string } | null
  } | null,
  provider: IntegrationProvider,
): ProviderConnectionStatus {
  if (!connection) return { provider, status: 'DISCONNECTED', createdAt: null, updatedAt: null }
  const status = !connection.credential
    ? 'DISCONNECTED'
    : connection.status === 'CONNECTED'
      ? provider === 'GARMIN'
        ? !connection.externalAccountId
          ? 'VERIFICATION_REQUIRED'
          : 'CONNECTED'
        : provider === 'INTERVALS' && connection.lastSuccessAt === null
          ? 'KEY_SAVED'
          : 'CONNECTED'
      : connection.status === 'EXPIRED'
        ? 'EXPIRED'
        : 'ERROR'
  return {
    provider,
    status,
    createdAt: connection.createdAt.toISOString(),
    updatedAt: connection.updatedAt.toISOString(),
  }
}

export async function getProviderConnectionStatus(
  owner: OwnerContext,
  provider: IntegrationProvider,
): Promise<ProviderConnectionStatus> {
  const prisma = await getPrismaClient()
  const connection = await prisma.integrationConnection.findUnique({
    where: { userId_provider: { userId: ownerId(owner), provider } },
    select: {
      provider: true,
      status: true,
      lastSuccessAt: true,
      externalAccountId: true,
      createdAt: true,
      updatedAt: true,
      credential: { select: { connectionId: true } },
    },
  })
  return publicStatus(connection, provider)
}

// One account per owner/provider. No caller supplies an owner or connection ID.
export async function saveProviderApiKey(
  owner: OwnerContext,
  provider: IntegrationProvider,
  rawKey: string,
  options: {
    verifiedGarminAccountId?: string
    expectedCredentialNonce?: Uint8Array
    expectedConnectionVersion?: ConnectionWriteVersion
    verifiedIntervalsCalendar?: boolean
  } = {},
): Promise<ProviderConnectionStatus> {
  const userId = ownerId(owner)
  const parsed = apiKeySchema.safeParse(rawKey)
  if (!parsed.success) throw new InvalidCredentialError()
  const key = parsed.data
  const garminAccountId = options.verifiedGarminAccountId
  if (
    provider === 'GARMIN' &&
    (!garminAccountId ||
      !/^[1-9]\d*$/.test(garminAccountId) ||
      !Number.isSafeInteger(Number(garminAccountId)))
  )
    throw new InvalidCredentialError()
  const prisma = await getPrismaClient()
  const existing = await prisma.integrationConnection.findUnique({
    where: { userId_provider: { userId, provider } },
    select: { id: true, externalAccountId: true },
  })
  if (existing) await requireOwnedConnection(owner, existing.id)
  if (
    provider === 'GARMIN' &&
    existing?.externalAccountId &&
    existing.externalAccountId !== garminAccountId
  )
    throw new GarminAccountMismatchError('ACCOUNT_MISMATCH')
  const connectionId = existing?.id ?? randomUUID()
  const encrypted = encryptCredential(key, userId, connectionId, provider)
  try {
    await prisma.$transaction(async (tx) => {
      if (options.expectedConnectionVersion) {
        // xmin changes on every committed row update, including Disconnect. Lock before
        // writing credentials so a concurrent replacement/removal cannot pass this check.
        const rows = await tx.$queryRaw<ConnectionWriteVersion[]>`
          SELECT id, xmin::text AS version FROM integration_connections
          WHERE user_id = ${userId}::uuid AND provider::text = ${provider}
          FOR UPDATE
        `
        const expected = options.expectedConnectionVersion
        if (rows.length !== 1 || rows[0].id !== expected.id || rows[0].version !== expected.version)
          throw new CredentialWriteConflictError()
      }
      const connection = await tx.integrationConnection.upsert({
        where: { userId_provider: { userId, provider } },
        create: { id: connectionId, userId, provider, authMethod: 'API_KEY', status: 'PENDING' },
        update: {},
        select: { id: true, authMethod: true, status: true, externalAccountId: true },
      })
      if (connection.id !== connectionId || connection.authMethod !== 'API_KEY')
        throw new CredentialUnavailableError()
      if (options.expectedCredentialNonce) {
        if (connection.status !== 'CONNECTED') throw new CredentialUnavailableError()
        const currentCredential = await tx.integrationCredential.findUnique({
          where: { connectionId: connection.id },
          select: { nonce: true },
        })
        if (
          !currentCredential ||
          !Buffer.from(currentCredential.nonce).equals(Buffer.from(options.expectedCredentialNonce))
        )
          throw new CredentialUnavailableError()
      }
      if (
        provider === 'GARMIN' &&
        connection.externalAccountId &&
        connection.externalAccountId !== garminAccountId
      )
        throw new GarminAccountMismatchError('ACCOUNT_MISMATCH')
      await tx.integrationCredential.upsert({
        where: { connectionId: connection.id },
        create: { userId, connectionId: connection.id, ...encrypted },
        update: { ...encrypted },
      })
      await tx.integrationConnection.update({
        where: { userId_id: { userId, id: connection.id } },
        data: {
          status: 'CONNECTED',
          externalAccountId: provider === 'GARMIN' ? garminAccountId : undefined,
          lastSuccessAt:
            provider === 'INTERVALS' && options.verifiedIntervalsCalendar ? new Date() : null,
          lastFailureAt: null,
        },
      })
      if (provider === 'GARMIN' && connection.externalAccountId === garminAccountId) {
        await tx.syncCursor.updateMany({
          where: { userId, connectionId: connection.id },
          data: { leaseToken: null, leaseExpiresAt: null, nextAttemptAt: null },
        })
        const cursors = await tx.syncCursor.findMany({
          where: { userId, connectionId: connection.id },
          select: { id: true, cursorOrCheckpoint: true },
        })
        for (const cursor of cursors) {
          const checkpoint = cursor.cursorOrCheckpoint
          if (
            checkpoint &&
            typeof checkpoint === 'object' &&
            !Array.isArray(checkpoint) &&
            checkpoint.actionRequired === true
          )
            await tx.syncCursor.update({
              where: { id: cursor.id },
              data: {
                cursorOrCheckpoint: {
                  ...checkpoint,
                  actionRequired: false,
                } as Prisma.InputJsonValue,
              },
            })
        }
      } else {
        await tx.syncCursor.deleteMany({
          where: {
            userId,
            connectionId: connection.id,
            ...(provider === 'INTERVALS'
              ? { NOT: { dataType: { startsWith: INTERVALS_PACE_REFERENCE_PREFIX } } }
              : {}),
          },
        })
      }
      if (provider === 'GARMIN' && !connection.externalAccountId)
        await tx.garminImportRateLimit.updateMany({
          where: { userId },
          data: { providerRetryAt: null },
        })
      await tx.syncRun.updateMany({
        where: { userId, connectionId: connection.id, status: 'RUNNING' },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorCode: 'CREDENTIAL_REPLACED',
          errorSafeMessage: 'Credential changed',
        },
      })
    })
  } catch (error) {
    if (
      provider === 'GARMIN' &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    )
      throw new GarminAccountMismatchError('ACCOUNT_ALREADY_LINKED')
    throw error
  }
  return getProviderConnectionStatus(owner, provider)
}

// Future provider adapters call this only inside server modules.
export async function readProviderApiKeySnapshot(
  owner: OwnerContext,
  provider: IntegrationProvider,
  options: { forVerification?: boolean } = {},
): Promise<{ key: string; nonce: Uint8Array; accountId: string | null }> {
  const prisma = await getPrismaClient()
  const connection = await prisma.integrationConnection.findUnique({
    where: { userId_provider: { userId: ownerId(owner), provider } },
    select: {
      id: true,
      status: true,
      authMethod: true,
      externalAccountId: true,
      credential: {
        select: {
          userId: true,
          connectionId: true,
          ciphertext: true,
          nonce: true,
          authTag: true,
          encryptionKeyVersion: true,
        },
      },
    },
  })
  if (
    !connection ||
    (connection.status !== 'CONNECTED' &&
      !(provider === 'INTERVALS' && options.forVerification && connection.status === 'ERROR')) ||
    connection.authMethod !== 'API_KEY'
  )
    throw new CredentialUnavailableError()
  const credential = connection.credential
  if (
    !credential ||
    credential.userId !== ownerId(owner) ||
    credential.connectionId !== connection.id
  )
    throw new CredentialUnavailableError()
  return {
    key: decryptCredential(credential, ownerId(owner), connection.id, provider),
    nonce: credential.nonce,
    accountId: connection.externalAccountId,
  }
}

export async function readProviderApiKey(
  owner: OwnerContext,
  provider: IntegrationProvider,
): Promise<string> {
  return (await readProviderApiKeySnapshot(owner, provider)).key
}

/** Lock the connection while a fetched provider record is persisted. */
export async function assertProviderApiKeySnapshotCurrent(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  provider: IntegrationProvider,
  nonce: Uint8Array,
  accountId?: string,
): Promise<void> {
  const userId = ownerId(owner)
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT connection.id
    FROM integration_connections AS connection
    JOIN integration_credentials AS credential
      ON credential.connection_id = connection.id
      AND credential.user_id = connection.user_id
    WHERE connection.user_id = ${userId}::uuid
      AND connection.provider::text = ${provider}
      AND connection.status = 'CONNECTED'
      AND credential.nonce = ${nonce}
      AND (${accountId ?? null}::text IS NULL OR connection.external_account_id = ${accountId ?? null})
    FOR UPDATE OF connection
  `
  if (rows.length !== 1) throw new CredentialUnavailableError()
}

/** The encrypted credential nonce changes on replacement, so an old request cannot update a new key. */
export async function recordProviderApiKeyAccess(
  owner: OwnerContext,
  provider: IntegrationProvider,
  nonce: Uint8Array,
  result: 'VERIFIED' | 'REJECTED',
): Promise<void> {
  const prisma = await getPrismaClient()
  await prisma.integrationConnection.updateMany({
    where: {
      userId: ownerId(owner),
      provider,
      status: provider === 'INTERVALS' ? { in: ['CONNECTED', 'ERROR'] } : 'CONNECTED',
      credential: { is: { userId: ownerId(owner), nonce: Uint8Array.from(nonce) } },
    },
    data:
      result === 'VERIFIED'
        ? { status: 'CONNECTED', lastSuccessAt: new Date(), lastFailureAt: null }
        : { status: 'ERROR', lastFailureAt: new Date() },
  })
}

export async function disconnectProvider(owner: OwnerContext, provider: IntegrationProvider) {
  const userId = ownerId(owner)
  const prisma = await getPrismaClient()
  const connection = await prisma.integrationConnection.findUnique({
    where: { userId_provider: { userId, provider } },
    select: { id: true },
  })
  if (!connection) return
  await requireOwnedConnection(owner, connection.id)
  await prisma.$transaction(async (tx) => {
    await tx.integrationConnection.update({
      where: { userId_id: { userId, id: connection.id } },
      data: { status: 'REVOKED' },
    })
    await tx.integrationCredential.deleteMany({ where: { userId, connectionId: connection.id } })
    await tx.syncCursor.deleteMany({
      where: {
        userId,
        connectionId: connection.id,
        ...(provider === 'INTERVALS'
          ? { NOT: { dataType: { startsWith: INTERVALS_PACE_REFERENCE_PREFIX } } }
          : {}),
      },
    })
    if (provider === 'GARMIN')
      await tx.garminImportRateLimit.updateMany({
        where: { userId },
        data: { providerRetryAt: null },
      })
    await tx.syncRun.updateMany({
      where: { userId, connectionId: connection.id, status: 'RUNNING' },
      data: {
        status: 'FAILED',
        finishedAt: new Date(),
        errorCode: 'CONNECTION_REMOVED',
        errorSafeMessage: 'Connection removed',
      },
    })
  })
}

/** Explicit destructive reset. The connection lock makes in-flight provider writes fail closed. */
export async function deleteAllImportedGarminData(owner: OwnerContext): Promise<void> {
  const userId = ownerId(owner)
  const prisma = await getPrismaClient()
  await prisma.$transaction(async (tx) => {
    const connection = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM integration_connections
      WHERE user_id = ${userId}::uuid AND provider = 'GARMIN'
      FOR UPDATE
    `
    await tx.plannedWorkout.updateMany({
      where: {
        userId,
        completionFromActivity: true,
        completedActivity: { sourceProvider: 'GARMIN' },
      },
      data: { completedActivityId: null, completedRevisionId: null, completionAt: null },
    })
    await tx.plannedWorkout.updateMany({
      where: { userId, completedActivity: { sourceProvider: 'GARMIN' } },
      data: { completedActivityId: null, completedRevisionId: null },
    })
    await reconcileOwnerPlanCompletionsInTransaction(tx, owner)
    const garminActivities = await tx.activity.findMany({
      where: { userId, sourceProvider: 'GARMIN' },
      select: { id: true },
    })
    const garminActivityIds = garminActivities.map((activity) => activity.id)
    if (garminActivityIds.length) {
      await tx.$queryRaw`SELECT id FROM goal_assessments WHERE user_id = ${userId}::uuid AND activity_id IS NOT NULL ORDER BY id FOR UPDATE`
      const assessments = await tx.goalAssessment.findMany({
        where: { userId, activityId: { in: garminActivityIds } },
        select: { id: true, status: true, result: true },
      })
      for (const assessment of assessments) {
        const missedSessions = readMissedAssessmentSessions(assessment.result)
        const assessmentSetup = readAssessmentSetup(assessment.result)
        await tx.goalAssessment.update({
          where: { userId_id: { userId, id: assessment.id } },
          data: {
            activityId: null,
            result:
              missedSessions.length || assessmentSetup
                ? { missedSessions, ...(assessmentSetup ? { assessmentSetup } : {}) }
                : Prisma.DbNull,
            ...(['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'].includes(assessment.status)
              ? { status: 'NO_DATA' }
              : {}),
            effort: null,
            discomfort: null,
            stoppedEarly: null,
          },
        })
      }
    }
    await tx.activity.deleteMany({ where: { userId, sourceProvider: 'GARMIN' } })
    await tx.dailyHealthMetric.deleteMany({ where: { userId, sourceProvider: 'GARMIN' } })
    await tx.garminImportRateLimit.deleteMany({ where: { userId } })
    if (connection.length === 1) {
      await tx.syncRun.deleteMany({ where: { userId, connectionId: connection[0].id } })
      await tx.syncCursor.deleteMany({ where: { userId, connectionId: connection[0].id } })
      await tx.integrationConnection.delete({
        where: { userId_id: { userId, id: connection[0].id } },
      })
    }
  })
}
