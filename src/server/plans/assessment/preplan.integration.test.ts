import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import { Prisma, type PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPrismaClient } from '@/server/db/client'
import { getOwnerContext, type OwnerContext } from '@/server/authorization/ownership'
import { getGoal } from '@/server/goals/goals'
import {
  getPrePlanAssessment,
  recordPrePlanAssessmentActivity,
  startPrePlanAssessment,
} from './preplan'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const requested = process.env.npm_lifecycle_event === 'test:db'
if (requested) config()
const enabled =
  requested &&
  ['test', 'development'].includes(process.env.APP_DATABASE_ENV ?? '') &&
  !!process.env.DATABASE_URL &&
  !!process.env.DIRECT_URL &&
  !process.env.VERCEL_ENV
if (requested && !enabled) throw new Error('Isolated development/test database required')

describe.skipIf(!enabled)('RUN-110 pre-plan assessment ownership and lifecycle', () => {
  let prisma: PrismaClient
  let owner: OwnerContext
  let other: OwnerContext
  let goalId: string
  const prefix = `run110-${randomUUID()}`

  beforeAll(async () => {
    prisma = await getPrismaClient()
    const first = await prisma.user.create({ data: { authSubject: `${prefix}-a` } })
    const second = await prisma.user.create({ data: { authSubject: `${prefix}-b` } })
    owner = getOwnerContext({ id: first.id, role: 'USER', email: null })
    other = getOwnerContext({ id: second.id, role: 'USER', email: null })
    goalId = (
      await prisma.goal.create({
        data: {
          userId: first.id,
          name: 'Synthetic current capacity goal',
          type: 'COMPLETION',
          distanceMeters: 5000,
          surface: 'ANY',
        },
      })
    ).id
  }, 30000)

  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
    await prisma.$disconnect()
  })

  it('creates one stable publishable workout without creating a Plan or revision', async () => {
    const first = await startPrePlanAssessment(owner, { goalId })
    const repeated = await startPrePlanAssessment(owner, { goalId })
    expect(repeated.id).toBe(first.id)
    expect(first.policyVersion).toBe('initial-assessment-v2')
    expect(first.status).toBe('PENDING')
    expect(first.definition).toMatchObject({ name: 'Optional easy running assessment' })
    expect(await prisma.trainingPlan.count({ where: { userId: owner.userId, goalId } })).toBe(0)
    expect(await prisma.planRevision.count({ where: { userId: owner.userId, goalId } })).toBe(0)
    await expect(getPrePlanAssessment(other, goalId)).resolves.toBeNull()
    await expect(getPrePlanAssessment(owner, goalId)).resolves.toMatchObject({ id: first.id })
  })

  it('uses a run-walk alternative only for explicit beginner or continuous-running limits', async () => {
    const goal = await getGoal(owner, goalId)
    expect(goal.id).toBe(goalId)
    await prisma.goalAssessment.deleteMany({ where: { userId: owner.userId, goalId } })
    await prisma.athleteProfile.upsert({
      where: { userId: owner.userId },
      create: { userId: owner.userId, runningBackground: 'new_runner' },
      update: { runningBackground: 'new_runner' },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId })
    expect(assessment.definition).toMatchObject({ name: 'Optional easy run walk assessment' })
    expect(JSON.stringify(assessment.definition)).toContain('Easy walk recover fully')
  })

  it('records a six-minute partial effort as useful evidence without requiring HR or full duration', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic partial assessment goal',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id })
    const activity = await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'GARMIN',
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(360000),
        elapsedMs: BigInt(420000),
        movingMs: BigInt(350000),
        distanceMeters: new Prisma.Decimal(900),
        avgHrBpm: null,
        maxHrBpm: null,
      },
    })
    await expect(
      recordPrePlanAssessmentActivity(owner, assessment.id, activity.id),
    ).resolves.toMatchObject({
      status: 'READY_TO_PLAN',
      result: {
        durationSeconds: 360,
        elapsedDurationSeconds: 420,
        movingDurationSeconds: 350,
        averageHrBpm: null,
        reliability: 'paired_observation',
      },
    })
    await expect(
      recordPrePlanAssessmentActivity(other, assessment.id, activity.id),
    ).rejects.toThrow()
  })
})
