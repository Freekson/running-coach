import type { PrismaClient } from '@prisma/client'
import type { OwnerContext } from '@/server/authorization/ownership'
import { contentFixture } from '../fixtures'

/** Provide a completed partial assessment for integration tests of later plan workflows. */
export async function seedRecordedAssessment(
  prisma: PrismaClient,
  owner: OwnerContext,
  goalId: string,
) {
  const existing = await prisma.goalAssessment.findFirst({
    where: { userId: owner.userId, setup: { goalId }, status: 'READY_TO_PLAN' },
  })
  if (existing) return existing
  const accountId = `test-assessment-${owner.userId}`
  const connection = await prisma.integrationConnection.upsert({
    where: { userId_provider: { userId: owner.userId, provider: 'GARMIN' } },
    create: {
      userId: owner.userId,
      provider: 'GARMIN',
      authMethod: 'API_KEY',
      status: 'CONNECTED',
      externalAccountId: accountId,
    },
    update: {},
  })
  const activity = await prisma.activity.create({
    data: {
      userId: owner.userId,
      sourceProvider: 'GARMIN',
      garminAccountId: connection.externalAccountId ?? accountId,
      sportType: 'RUNNING',
      startedAt: new Date(),
      listStartedAt: new Date(),
      totalMs: BigInt(120000),
    },
  })
  const draft = await prisma.planDraft.findFirst({
    where: { userId: owner.userId, goalId, planId: null, state: { not: 'APPROVED' } },
    orderBy: { updatedAt: 'desc' },
    select: { id: true },
  })
  const setup = await prisma.planSetup.create({
    data: { userId: owner.userId, goalId, ...(draft ? { draftId: draft.id } : {}) },
  })
  return prisma.goalAssessment.create({
    data: {
      userId: owner.userId,
      setupId: setup.id,
      policyVersion: 'initial-assessment-v2',
      status: 'READY_TO_PLAN',
      scheduledDate: new Date(),
      timezone: 'UTC',
      definition: contentFixture().workouts[0].definition,
      activityId: activity.id,
    },
  })
}
