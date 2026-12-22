import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const context = vi.hoisted(() => ({ cookie: '' }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ Cookie: context.cookie }) }))

import { getPrismaClient } from '@/server/db/client'
import { getCurrentUser } from './current-user'
import { getOwnerContext, type OwnerContext } from '@/server/authorization/ownership'
import { createPlanDraft } from '@/server/plans/drafts'
import {
  approvePlanDraft,
  saveGeneratedPlan,
  validateGeneratedPlan,
  lockPlannedWorkout,
  getTrainingPlan,
} from '@/server/plans/revisions'
import { cleanupEndedPlan, endTrainingPlan } from '@/server/plans/lifecycle'
import { constraintsFixture, contentFixture } from '@/server/plans/fixtures'

const requested = process.env.npm_lifecycle_event === 'test:routes'
if (requested) config()
const origin = new URL(process.env.ROOT_ROUTES_ORIGIN ?? 'http://localhost:3000')
const enabled =
  requested &&
  ['test', 'development'].includes(process.env.APP_DATABASE_ENV ?? '') &&
  !!process.env.DATABASE_URL &&
  !!process.env.DIRECT_URL &&
  !process.env.VERCEL_ENV
if (
  requested &&
  (!enabled ||
    origin.protocol !== 'http:' ||
    !['localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.pathname !== '/' ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash)
)
  throw new Error(
    'Route E2E needs an isolated development/test database and a local HTTP app server',
  )

describe.skipIf(!enabled)('RUN-93 real HTTP app routes and auth', () => {
  let prisma: PrismaClient
  const prefix = `run93-${randomUUID()}`
  const authIds: string[] = [],
    hashes: string[] = []
  let athlete: { cookie: string; owner: OwnerContext }, admin: typeof athlete
  let goalId: string, draftId: string, canceledId: string, completedId: string, revisionId: string

  async function request(path: string, cookie?: string, init: RequestInit = {}) {
    return fetch(new URL(path, origin), {
      ...init,
      redirect: 'manual',
      headers: { ...init.headers, ...(cookie ? { Cookie: cookie } : {}) },
      signal: AbortSignal.timeout(30_000),
    })
  }
  async function identity() {
    const token = randomBytes(32).toString('hex')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    hashes.push(tokenHash)
    await prisma.authInvitation.create({
      data: { tokenHash, expiresAt: new Date(Date.now() + 300_000) },
    })
    const response = await request('/api/auth/sign-up/email', undefined, {
      method: 'POST',
      headers: { Origin: origin.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Synthetic Route Athlete',
        email: `${prefix}-${authIds.length}@example.test`,
        password: `Test-${randomUUID()}-passphrase`,
        invitationToken: token,
        role: 'ADMIN',
      }),
    })
    expect(response.status).toBe(200)
    const data = await response.json()
    authIds.push(data.user.id)
    const cookie = response.headers.get('set-cookie')?.split(';', 1)[0] ?? ''
    expect(Boolean(cookie)).toBe(true)
    context.cookie = cookie
    const user = await getCurrentUser()
    if (!user) throw new Error('Synthetic route session unavailable')
    expect(user.role).toBe('USER')
    return { cookie, owner: getOwnerContext(user) }
  }
  beforeAll(async () => {
    prisma = await getPrismaClient()
    expect((await request('/api/health')).status).toBe(200)
    athlete = await identity()
    admin = await identity()
    await prisma.user.update({ where: { id: admin.owner.userId }, data: { role: 'ADMIN' } })
    goalId = (
      await prisma.goal.create({
        data: {
          userId: athlete.owner.userId,
          name: `${prefix} private goal`,
          type: 'COMPLETION',
          distanceMeters: 5000,
          surface: 'ANY',
          targetDate: new Date('2090-01-28'),
        },
      })
    ).id
    // A recent activity allows these route fixtures to create plans without an assessment.
    const recentActivity = new Date()
    await prisma.activity.create({
      data: {
        userId: athlete.owner.userId,
        sourceProvider: 'MANUAL',
        sportType: 'CYCLING',
        startedAt: recentActivity,
        listStartedAt: recentActivity,
        totalMs: BigInt(1200000),
      },
    })
    const draft = await createPlanDraft(athlete.owner, { goalId, constraints: constraintsFixture })
    draftId = draft.id
    for (const completed of [false, true]) {
      const content = contentFixture()
      content.macroPlan.endDate = '2090-01-28'
      content.macroPlan.phases[0].endDate = '2090-01-28'
      const source = await createPlanDraft(athlete.owner, {
        goalId,
        constraints: constraintsFixture,
      })
      const generated = await saveGeneratedPlan(
        athlete.owner,
        { draftId: source.id, expectedVersion: source.version },
        content,
      )
      const validated = await validateGeneratedPlan(athlete.owner, {
        draftId: source.id,
        expectedVersion: generated.version,
      })
      const revision = await approvePlanDraft(athlete.owner, {
        draftId: source.id,
        expectedVersion: validated.version,
        expectedRevisionId: null,
        approve: true,
      })
      if (completed) {
        completedId = revision.planId
        await lockPlannedWorkout(athlete.owner, {
          planId: completedId,
          expectedRevisionId: revision.id,
          workoutId: content.workouts[0].workoutId,
          completed: true,
        })
        // A workout checkmark alone does not establish Goal achievement.
        expect((await getTrainingPlan(athlete.owner, completedId)).status).toBe('ACTIVE')
        const startedAt = new Date()
        await prisma.activity.create({
          data: {
            userId: athlete.owner.userId,
            sourceProvider: 'MANUAL',
            sportType: 'RUNNING',
            startedAt,
            listStartedAt: startedAt,
            distanceMeters: 5000,
            elapsedMs: BigInt(1500000),
          },
        })
        expect(await getTrainingPlan(athlete.owner, completedId)).toMatchObject({
          status: 'COMPLETED',
          completionSource: 'AUTO',
        })
      } else {
        canceledId = revision.planId
        revisionId = revision.id
        await endTrainingPlan(athlete.owner, {
          planId: canceledId,
          expectedRevisionId: revision.id,
          status: 'CANCELED',
          confirm: true,
          removeRemoteWorkouts: false,
        })
        expect(
          await cleanupEndedPlan(athlete.owner, {
            planId: canceledId,
            expectedRevisionId: revision.id,
            confirm: true,
          }),
        ).toEqual({ finished: true })
      }
    }
  }, 90_000)
  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { authSubject: { in: authIds } } })
    await prisma.authUser.deleteMany({ where: { id: { in: authIds } } })
    await prisma.authInvitation.deleteMany({ where: { tokenHash: { in: hashes } } })
    await prisma.$disconnect()
  }, 30_000)
  // Real HTTP routes may need cold compilation in CI before answering requests.
  it('preserves anonymous revision state through legacy redirect and sign-in', async () => {
    const path = `/training/plan/${canceledId}?revisionId=${revisionId}`
    const legacy = await request(`/app${path}`)
    expect(legacy.status).toBe(308)
    expect(
      new URL(legacy.headers.get('location')!, origin).pathname +
        new URL(legacy.headers.get('location')!, origin).search,
    ).toBe(path)
    const canonical = await request(path)
    expect(canonical.status).toBe(307)
    expect(new URL(canonical.headers.get('location')!, origin).searchParams.get('next')).toBe(path)
  }, 60_000)
  it('renders Dashboard and canonical pages with a real authenticated session', async () => {
    for (const path of [
      '/',
      '/training',
      '/plans',
      '/goals',
      '/calendar',
      '/health',
      '/settings',
    ]) {
      const response = await request(path, athlete.cookie)
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html.includes('data-app-shell')).toBe(true)
      expect(html.includes('href="/app/')).toBe(false)
      expect(html.includes('Private training plans are coming soon.')).toBe(false)
    }
  }, 90_000)
  it('keeps ADMIN role gates and foreign goal/plan/draft data private', async () => {
    const denied = await request('/admin', athlete.cookie)
    // A notFound after streaming starts can carry HTTP 200; the private UI must
    // still be absent, while the JSON API has an unambiguous 403 contract.
    expect([200, 404].includes(denied.status)).toBe(true)
    expect((await denied.text()).includes('Generate invite link')).toBe(false)
    const allowed = await request('/admin', admin.cookie)
    expect(allowed.status).toBe(200)
    expect((await allowed.text()).includes('Generate invite link')).toBe(true)
    expect((await request('/api/admin/operations', athlete.cookie)).status).toBe(403)
    const foreignGoal = await request(`/goals/${goalId}/edit`, admin.cookie)
    expect([200, 404].includes(foreignGoal.status)).toBe(true)
    expect((await foreignGoal.text()).includes(`${prefix} private goal`)).toBe(false)
    for (const path of [
      `/training/plan/${canceledId}`,
      `/training/plan/${completedId}`,
      `/training/plan/new?goalId=${goalId}&draftId=${draftId}`,
    ]) {
      const response = await request(path, admin.cookie)
      expect((await response.text()).includes(`${prefix} private goal`)).toBe(false)
    }
  }, 60_000)
  it('preserves terminal history and exact draft URLs, including deleted draft recovery', async () => {
    for (const [id, outcome] of [
      [canceledId, 'Canceled plan'],
      [completedId, 'Completed plan'],
    ]) {
      const response = await request(`/training/plan/${id}`, athlete.cookie)
      expect(response.status).toBe(200)
      const html = await response.text()
      const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
      expect(text).toContain(outcome)
      expect(html.includes('>Update plan<')).toBe(false)
    }
    const path = `/training/plan/new?goalId=${goalId}&draftId=${draftId}`
    expect((await request(path, athlete.cookie)).status).toBe(200)
    await prisma.planDraft.delete({ where: { id: draftId } })
    const deleted = await request(path, athlete.cookie)
    expect(deleted.status).toBe(200)
    expect((await deleted.text()).includes('Draft unavailable')).toBe(true)
  }, 60_000)
  it('retires status, keeps health public and rejects uninvited signup', async () => {
    expect((await request('/status')).status).toBe(404)
    expect((await request('/api/health', undefined, { method: 'POST' })).status).toBe(405)
    const health = await request('/api/health')
    expect(await health.json()).toEqual({ status: 'ok' })
    expect(health.headers.get('set-cookie')).toBeNull()
    const signup = await request('/api/auth/sign-up/email', undefined, {
      method: 'POST',
      headers: { Origin: origin.origin, 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(signup.status).toBe(403)
  }, 60_000)
  it('rejects a revoked session at the authenticated root', async () => {
    await prisma.authSession.deleteMany({ where: { userId: authIds[0] } })
    expect((await request('/', athlete.cookie)).status).toBe(307)
  }, 60_000)
})
