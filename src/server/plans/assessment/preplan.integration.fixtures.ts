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
    where: { userId: owner.userId, goalId },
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
  return prisma.goalAssessment.create({
    data: {
      userId: owner.userId,
      goalId,
      policyVersion: 'initial-assessment-v2',
      status: 'READY_TO_PLAN',
      scheduledDate: new Date(),
      timezone: 'UTC',
      definition: contentFixture().workouts[0].definition,
      activityId: activity.id,
    },
  })
}
