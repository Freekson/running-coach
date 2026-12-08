import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPrismaClient } from '@/server/db/client'
import {
  getOwnerContext,
  InvalidOwnerContextError,
  OwnedResourceNotFoundError,
} from '@/server/authorization/ownership'
import { createPlanDraft, getPlanDraft, updatePlanDraftConstraints } from '@/server/plans/drafts'
import { archiveGoal, deleteGoal, getGoal, GoalInUseError, listGoals, saveGoal } from './goals'
import {
  archiveGoalAction,
  deleteGoalAction,
  saveGoalAction,
} from '@/app/(auth)/(app)/goals/actions'
import type { GoalInput } from '@/lib/goals'
import { getEditableGoal, GoalReadOnlyError, listGoalsWithProgress } from './goals'
import { normalizeGarminActivitySummary } from '@/server/garmin/normalization'
import { importCanonicalActivity } from '@/server/activity/import'
import {
  getGoalsSnapshot,
  saveGoalWithReceipt,
  archiveGoalWithReceipt,
  deleteGoalWithReceipt,
} from './goals'
import {
  acceptGoalMutation,
  acceptGoalSnapshot,
  createGoalState,
  goalStateRecords,
  seesGoalMutation,
} from '@/app/(auth)/(app)/goals/goal-state'
import { readGoalSnapshotMetadata } from './snapshot'

const { getCurrentUser } = vi.hoisted(() => ({ getCurrentUser: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class AccountUnavailableError extends Error {},
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const requested = process.env.npm_lifecycle_event === 'test:db'
if (requested) config()
const enabled =
  requested &&
  ['test', 'development'].includes(process.env.APP_DATABASE_ENV ?? '') &&
  !!process.env.DATABASE_URL &&
  !!process.env.DIRECT_URL &&
  !process.env.VERCEL_ENV
if (requested && !enabled) throw new Error('Isolated development/test database required')

const goalInput: GoalInput = {
  name: 'A synthetic goal',
  type: 'COMPLETION',
  distanceMeters: 3000,
  targetTimeSeconds: null,
  targetCount: null,
  measurementWindow: null,
  durationWeeks: null,
  surface: 'TRACK',
  elevationGainM: null,
}

describe.skipIf(!enabled)('RUN-32 PostgreSQL ownership and draft boundaries', () => {
  let prisma: PrismaClient
  const prefix = `run32-${randomUUID()}`
  beforeAll(async () => {
    prisma = await getPrismaClient()
  }, 30000)
  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
    await prisma.$disconnect()
  })

  it('keeps a legacy Performance goal readable and owner-repairable while refusing planning without a target time', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-target-repair` } })
    const foreign = await prisma.user.create({
      data: { authSubject: `${prefix}-target-repair-other`, role: 'ADMIN' },
    })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const other = getOwnerContext({ id: foreign.id, role: 'ADMIN', email: null })
    const legacy = await prisma.goal.create({
      data: {
        userId: user.id,
        name: 'Synthetic legacy performance',
        type: 'PERFORMANCE',
        distanceMeters: 3000,
        surface: 'TRACK',
        targetTimeSeconds: null,
      },
    })
    expect(await getGoal(owner, legacy.id)).toMatchObject({
      type: 'PERFORMANCE',
      targetTimeSeconds: null,
    })
    await expect(createPlanDraft(owner, { goalId: legacy.id })).rejects.toThrow('Set a target time')
    const repair = { ...goalInput, type: 'PERFORMANCE' as const, targetTimeSeconds: 900 }
    await expect(saveGoal(other, repair, legacy.id)).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )
    await saveGoal(owner, repair, legacy.id)
    expect(await createPlanDraft(owner, { goalId: legacy.id })).toMatchObject({ goalId: legacy.id })
    expect((await getGoal(owner, legacy.id)).targetTimeSeconds).toBe(900)
  })

  it.each<[Partial<GoalInput>, string]>([
    [{ type: 'PERFORMANCE', distanceMeters: 5000, targetTimeSeconds: 1500 }, '5 km under 25 min'],
    [{ type: 'COMPLETION', distanceMeters: 21097.5 }, 'Complete a half marathon'],
    [
      { type: 'VOLUME', distanceMeters: 100000, measurementWindow: 'MONTH' },
      'Run 100 km per month',
    ],
    [
      {
        type: 'CONSISTENCY',
        durationWeeks: 8,
        distanceMeters: null,
        targetCount: 4,
        measurementWindow: 'WEEK',
      },
      'Run 4 times per week',
    ],
  ])(
    'RUN-87 saves unnamed %o goals with meaningful titles',
    async (patch, name) => {
      const user = await prisma.user.create({
        data: { authSubject: `${prefix}-unnamed-${patch.type}` },
      })
      const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
      const saved = await saveGoal(owner, { ...goalInput, ...patch, name: ' \t ' })
      expect(saved.name).toBe(name)
      expect((await getGoal(owner, saved.id)).name).toBe(name)
    },
    30000,
  )

  it('RUN-87 allocates names concurrently within the owner, including custom and archived collisions', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-names` } })
    const otherUser = await prisma.user.create({ data: { authSubject: `${prefix}-other-names` } })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const other = getOwnerContext({ id: otherUser.id, role: 'ADMIN', email: null })
    const input = {
      ...goalInput,
      type: 'PERFORMANCE' as const,
      distanceMeters: 5000,
      targetTimeSeconds: 1500,
    }
    const base = '5 km under 25 min'
    const custom = await saveGoal(owner, { ...input, name: `  ${base}  ` })
    await archiveGoal(owner, custom.id, true)
    await saveGoal(owner, { ...input, name: `${base} (3)` })
    const first = await saveGoal(owner, { ...input, name: '' })
    expect(first.name).toBe(`${base} (2)`)

    // Separate service calls use overlapping real PostgreSQL transactions.
    const concurrent = await Promise.all(
      Array.from({ length: 3 }, () => saveGoal(owner, { ...input, name: undefined })),
    )
    expect(concurrent.map((goal) => goal.name).sort()).toEqual([
      `${base} (4)`,
      `${base} (5)`,
      `${base} (6)`,
    ])
    expect((await saveGoal(other, { ...input, name: '' })).name).toBe(base)
    expect((await listGoals(other)).map((goal) => goal.name)).toEqual([base])
    expect((await listGoals(owner)).map((goal) => goal.name).sort()).toEqual(
      [base, ...Array.from({ length: 5 }, (_, index) => `${base} (${index + 2})`)].sort(),
    )
    // Explicit names stay explicit, even if a matching generated title exists.
    expect((await saveGoal(owner, { ...input, name: first.name })).name).toBe(first.name)
    expect((await getGoal(owner, custom.id)).name).toBe(base)

    const draft = await createPlanDraft(owner, { goalId: first.id })
    await saveGoal(owner, { ...input, name: first.name, distanceMeters: 6000 }, first.id)
    expect((await getGoal(owner, first.id)).name).toBe(first.name)
    expect((await getPlanDraft(owner, draft.id)).goalId).toBe(first.id)
    await expect(deleteGoal(owner, first.id)).rejects.toBeInstanceOf(GoalInUseError)
    await expect(saveGoal(owner, { ...input, name: '' }, first.id)).rejects.toThrow()
    await expect(saveGoal(other, input, first.id)).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )

    getCurrentUser.mockResolvedValue(null)
    expect(await saveGoalAction({ ...input, name: '' })).toEqual({
      success: false,
      error: 'Sign in to manage your goals.',
    })
    getCurrentUser.mockResolvedValue({ id: user.id, role: 'USER', email: null })
    const localized = await saveGoalAction(
      { ...input, distanceMeters: 17300, targetTimeSeconds: 3000, name: '' },
      undefined,
      'de-DE',
    )
    expect(localized).toMatchObject({ success: true, value: { name: '17,3 km under 50 min' } })
    expect((await saveGoalAction({ ...input, name: '', userId: otherUser.id })).success).toBe(false)
  }, 60000)

  it('ties snapshots and mutation receipts to actual commits, including a delayed repeatable read', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-snapshots` } })
    const otherUser = await prisma.user.create({
      data: { authSubject: `${prefix}-snapshots-other` },
    })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const other = getOwnerContext({ id: otherUser.id, role: 'USER', email: null })
    const initial = await getGoalsSnapshot(owner)
    expect(initial.goals).toEqual([])
    expect(initial.ownerId).toBe(user.id)
    const created = await saveGoalWithReceipt(owner, { ...goalInput, durationWeeks: null })
    expect(created.receipt.ownerId).toBe(user.id)
    expect(seesGoalMutation(initial.snapshot, created.receipt.transactionId)).toBe(false)
    let state = acceptGoalMutation(createGoalState(initial), created.value.id, created)
    const afterCreate = await getGoalsSnapshot(owner)
    expect(seesGoalMutation(afterCreate.snapshot, created.receipt.transactionId)).toBe(true)
    const [databaseVisibility] = await prisma.$queryRaw<{ visible: boolean }[]>`
      SELECT pg_visible_in_snapshot(${created.receipt.transactionId}::xid8, ${afterCreate.snapshot}::pg_snapshot) AS visible
    `
    expect(databaseVisibility.visible).toBe(true)
    state = acceptGoalSnapshot(state, afterCreate)
    expect(state.confirmed.size).toBe(0)
    expect(goalStateRecords(state).map((goal) => goal.id)).toEqual([created.value.id])
    expect((await getGoalsSnapshot(other)).goals).toEqual([])
    await expect(getGoalsSnapshot({ userId: user.id })).rejects.toBeInstanceOf(
      InvalidOwnerContextError,
    )

    let establish: (() => void) | undefined, release: (() => void) | undefined
    const established = new Promise<void>((resolve) => {
      establish = resolve
    })
    const resume = new Promise<void>((resolve) => {
      release = resolve
    })
    const delayedRead = prisma.$transaction(
      async (tx) => {
        const metadata = await readGoalSnapshotMetadata(tx)
        establish?.()
        await resume
        const count = await tx.goal.count({ where: { userId: user.id, id: created.value.id } })
        return { ...metadata, count }
      },
      { isolationLevel: 'RepeatableRead', timeout: 10000 },
    )
    await established
    let deleted
    try {
      deleted = await deleteGoalWithReceipt(owner, created.value.id)
    } finally {
      release?.()
    }
    const oldRead = await delayedRead
    expect(oldRead.count).toBe(1)
    expect(seesGoalMutation(oldRead.snapshot, deleted.receipt.transactionId)).toBe(false)
    state = acceptGoalMutation(state, created.value.id, deleted)
    state = acceptGoalSnapshot(state, { ...oldRead, ownerId: user.id, goals: afterCreate.goals })
    expect(goalStateRecords(state)).toEqual([])
    const afterDelete = await getGoalsSnapshot(owner)
    expect(seesGoalMutation(afterDelete.snapshot, deleted.receipt.transactionId)).toBe(true)
    state = acceptGoalSnapshot(state, afterDelete)
    expect(state.confirmed.size).toBe(0)
    expect(goalStateRecords(state)).toEqual([])

    const another = await saveGoalWithReceipt(owner, { ...goalInput, durationWeeks: null })
    const archived = await archiveGoalWithReceipt(owner, another.value.id, true)
    const restored = await archiveGoalWithReceipt(owner, another.value.id, false)
    expect(seesGoalMutation(restored.receipt.snapshot, archived.receipt.transactionId)).toBe(true)
    expect(seesGoalMutation(archived.receipt.snapshot, restored.receipt.transactionId)).toBe(false)
  }, 30000)

  it('imports recorded surfaces and blocks achieved/completed/archived edits at the server boundary', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-read-only` } })
    const otherUser = await prisma.user.create({
      data: { authSubject: `${prefix}-read-only-other`, role: 'ADMIN' },
    })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const other = getOwnerContext({ id: otherUser.id, role: 'ADMIN', email: null })
    const account = `${prefix}-account`
    await prisma.integrationConnection.create({
      data: {
        userId: user.id,
        provider: 'GARMIN',
        authMethod: 'OAUTH',
        externalAccountId: account,
      },
    })
    const completion = await saveGoal(owner, {
      ...goalInput,
      type: 'COMPLETION',
      surface: 'TRAIL',
      distanceMeters: 5000,
      durationWeeks: null,
    })
    const performance = await saveGoal(owner, {
      ...goalInput,
      type: 'PERFORMANCE',
      surface: 'TRAIL',
      distanceMeters: 5000,
      targetTimeSeconds: 1600,
      durationWeeks: null,
    })
    // Surface/read-only behavior needs genuinely post-creation evidence.
    await prisma.goal.updateMany({
      where: { userId: user.id },
      data: { createdAt: new Date('2026-11-01T00:00:00Z') },
    })
    const normalized = normalizeGarminActivitySummary(owner, {
      activityId: `${prefix}-surface`,
      activityType: { typeKey: 'trail_running' },
      startTimeGMT: '2026-11-12 06:00:00',
      distance: 5000,
      duration: 1500,
      elapsedDuration: 1500,
    })
    const imported = await importCanonicalActivity(owner, normalized, { garminAccountId: account })
    expect(
      (await prisma.activity.findUniqueOrThrow({ where: { id: imported.id } })).surfaceType,
    ).toBe('TRAIL')
    // Legacy rows also work immediately, without a backfill.
    await prisma.activity.update({ where: { id: imported.id }, data: { surfaceType: null } })
    for (const goal of [completion, performance]) {
      expect(
        (await listGoalsWithProgress(owner)).find((item) => item.id === goal.id)?.progress.achieved,
      ).toBe(true)
      await expect(getEditableGoal(owner, goal.id)).rejects.toBeInstanceOf(GoalReadOnlyError)
      await expect(
        saveGoal(owner, { ...goalInput, name: 'Forbidden edit' }, goal.id),
      ).rejects.toBeInstanceOf(GoalReadOnlyError)
      await expect(saveGoal(other, goalInput, goal.id)).rejects.toBeInstanceOf(
        OwnedResourceNotFoundError,
      )
      getCurrentUser.mockResolvedValue({ id: user.id, role: 'USER', email: null })
      expect(await saveGoalAction(goalInput, goal.id)).toEqual({
        success: false,
        error: new GoalReadOnlyError().message,
      })
      expect((await getGoal(owner, goal.id)).name).toBe(goal.name)
    }
    const archived = await saveGoal(owner, { ...goalInput, durationWeeks: null, surface: 'ROAD' })
    await archiveGoal(owner, archived.id, true)
    await expect(saveGoal(owner, goalInput, archived.id)).rejects.toBeInstanceOf(GoalReadOnlyError)
    await archiveGoal(owner, archived.id, false)
    expect(
      (await saveGoal(owner, { ...goalInput, name: 'Editable after restore' }, archived.id)).name,
    ).toBe('Editable after restore')
    getCurrentUser.mockResolvedValue(null)
    expect((await saveGoalAction(goalInput, completion.id)).success).toBe(false)
  }, 30000)

  it('RUN-101 excludes historic Garmin results, preserves creation on edit/Plan creation, and counts late imports once per Goal', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-run101` } })
    const foreign = await prisma.user.create({
      data: { authSubject: `${prefix}-run101-other`, role: 'ADMIN' },
    })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const other = getOwnerContext({ id: foreign.id, role: 'ADMIN', email: null })
    const account = `${prefix}-run101-account`
    await prisma.integrationConnection.create({
      data: {
        userId: user.id,
        provider: 'GARMIN',
        authMethod: 'OAUTH',
        externalAccountId: account,
      },
    })
    await prisma.athleteProfile.create({
      data: { userId: user.id, preferredTimezone: 'Asia/Tokyo' },
    })
    const summary = {
      activityId: `${prefix}-run101-old`,
      activityType: { typeKey: 'running' },
      startTimeGMT: '2026-01-01 06:00:00',
      distance: 5000,
      duration: 1500,
      elapsedDuration: 1500,
    }
    const historic = normalizeGarminActivitySummary(owner, summary)
    const old = await importCanonicalActivity(owner, historic, { garminAccountId: account })
    const completionInput = { ...goalInput, surface: 'ANY' as const, distanceMeters: 5000 }
    const completion = await saveGoal(owner, completionInput)
    const performance = await saveGoal(owner, {
      ...completionInput,
      type: 'PERFORMANCE',
      targetTimeSeconds: 1600,
    })
    for (const goal of [completion, performance]) {
      expect(goal.progress).toMatchObject({ status: 'ACTIVE', achieved: false, runCount: 0 })
      expect(goal.progress.from).not.toBeNull()
    }
    const boundary = completion.measurementStartedAt!
    const at = new Date(new Date(performance.measurementStartedAt!).getTime() + 86400000 * 3)
    // Same local day, but one millisecond before activation, is still ineligible.
    await prisma.activity.update({
      where: { id: old.id },
      data: {
        startedAt: new Date(new Date(boundary).getTime() - 1),
      },
    })
    const edited = await saveGoal(
      owner,
      { ...completionInput, name: 'Edited target' },
      completion.id,
    )
    expect(edited.measurementStartedAt).toBe(boundary)
    expect(edited.progress.achieved).toBe(false)
    const draft = await createPlanDraft(owner, { goalId: completion.id })
    expect((await getGoal(owner, completion.id)).measurementStartedAt).toBe(boundary)
    const draftBefore = await getPlanDraft(owner, draft.id)
    await archiveGoal(owner, completion.id, true)
    expect(
      (await listGoalsWithProgress(owner, at)).find((g) => g.id === completion.id)?.progress.status,
    ).toBe('ARCHIVED')
    await archiveGoal(owner, completion.id, false)
    await prisma.activity.create({
      data: {
        userId: foreign.id,
        sourceProvider: 'MANUAL',
        sportType: 'RUNNING',
        startedAt: new Date(new Date(boundary).getTime() + 1000),
        listStartedAt: new Date(new Date(boundary).getTime() + 1000),
        distanceMeters: 5000,
        elapsedMs: 1500000,
      },
    })
    expect((await listGoalsWithProgress(owner, at)).every((g) => !g.progress.achieved)).toBe(true)
    const lap = {
      lapIndex: 0,
      startedAt: historic.startedAt,
      distanceMeters: 5000,
      elapsedMs: 1500000,
      movingMs: null,
      avgHrBpm: null,
      avgSpeedMps: null,
      cadenceStepsPerMinute: null,
      sourceRecordType: 'FIT_LAP' as const,
    }
    // Backfill and FIT enrichment must not make a historical run eligible.
    expect(
      (
        await importCanonicalActivity(
          owner,
          { ...historic, laps: [lap] },
          {
            garminAccountId: account,
          },
        )
      ).id,
    ).toBe(old.id)
    expect((await listGoalsWithProgress(owner, at)).every((g) => !g.progress.achieved)).toBe(true)
    const future = normalizeGarminActivitySummary(owner, {
      ...summary,
      activityId: `${prefix}-run101-future`,
      startTimeGMT: new Date(new Date(performance.measurementStartedAt!).getTime() + 1000)
        .toISOString()
        .slice(0, -1),
    })
    const imported = await importCanonicalActivity(owner, future, { garminAccountId: account })
    const repeated = await importCanonicalActivity(owner, future, { garminAccountId: account })
    expect(repeated.id).toBe(imported.id)
    await importCanonicalActivity(
      owner,
      { ...future, laps: [{ ...lap, startedAt: future.startedAt }] },
      {
        garminAccountId: account,
      },
    )
    // A delayed upload's insertion timestamp cannot replace the actual activity start.
    await prisma.activity.update({ where: { id: imported.id }, data: { importedAt: at } })
    for (const preferredTimezone of ['Asia/Tokyo', 'America/New_York']) {
      await prisma.athleteProfile.update({
        where: { userId: user.id },
        data: { preferredTimezone },
      })
      for (const goal of await listGoalsWithProgress(owner, at)) {
        expect(goal.progress).toMatchObject({ achieved: true, status: 'ACHIEVED', runCount: 1 })
      }
    }
    expect(await listGoalsWithProgress(other, at)).toEqual([])
    expect(await getPlanDraft(owner, draft.id)).toEqual(draftBefore)
    expect((await getGoal(owner, completion.id)).measurementStartedAt).toBe(boundary)
    expect(
      (
        await prisma.activity.findUniqueOrThrow({ where: { id: old.id } })
      ).distanceMeters?.toNumber(),
    ).toBe(5000)
  }, 60000)

  it('RUN-45 calculates from only the owner’s eligible activities, never another athlete’s runs', async () => {
    const a = await prisma.user.create({
      data: { authSubject: `${prefix}-progress-a`, role: 'ADMIN' },
    })
    const b = await prisma.user.create({ data: { authSubject: `${prefix}-progress-b` } })
    const ownerA = getOwnerContext({ id: a.id, role: 'ADMIN', email: null })
    const ownerB = getOwnerContext({ id: b.id, role: 'USER', email: null })
    const volume = {
      ...goalInput,
      type: 'VOLUME',
      distanceMeters: 10000,
      surface: 'ANY',
      durationWeeks: null,
      measurementWindow: 'MONTH',
    }
    await saveGoal(ownerA, volume)
    await saveGoal(ownerB, volume)
    await prisma.athleteProfile.create({ data: { userId: a.id, preferredTimezone: 'Asia/Tokyo' } })
    const activity = {
      sourceProvider: 'MANUAL' as const,
      sportType: 'RUNNING',
      startedAt: new Date('2026-11-05T12:00:00Z'),
      listStartedAt: new Date('2026-11-05T12:00:00Z'),
      distanceMeters: 3000,
    }
    const first = await prisma.activity.create({ data: { ...activity, userId: a.id } })
    await prisma.activity.createMany({
      data: [
        { ...activity, userId: b.id, distanceMeters: 20000 },
        { ...activity, userId: a.id, sportType: 'CYCLING', distanceMeters: 50000 },
        { ...activity, userId: a.id, startedAt: new Date('2026-12-01T00:00:00Z') },
        { ...activity, userId: a.id, sourceProvider: 'GARMIN', garminAccountId: 'unverified' },
        { ...activity, userId: a.id, startedAt: new Date('2026-10-30T00:00:00Z') },
      ],
    })
    await prisma.goal.updateMany({
      where: { userId: { in: [ownerA.userId, ownerB.userId] } },
      data: { createdAt: new Date('2026-11-01T00:00:00Z') },
    })
    const now = new Date('2026-11-14T06:00:00Z')
    expect((await listGoalsWithProgress(ownerA, now))[0].progress).toMatchObject({
      distanceMeters: 3000,
      percent: 30,
      status: 'ACTIVE',
      timezone: 'Asia/Tokyo',
    })
    expect((await listGoalsWithProgress(ownerB, now))[0].progress).toMatchObject({
      distanceMeters: 20000,
      percent: 100,
      status: 'ACHIEVED',
    })
    const duplicate = await prisma.activity.create({ data: { ...activity, userId: a.id } })
    const [firstActivityId, secondActivityId] = [first.id, duplicate.id].sort()
    await prisma.activityDuplicateCandidate.create({
      data: {
        userId: a.id,
        firstActivityId,
        secondActivityId,
      },
    })
    expect((await listGoalsWithProgress(ownerA, now))[0].progress.distanceMeters).toBe(0)
  }, 30000)

  it('isolates goals and independent draft constraints, including ADMIN and nested FK attacks', async () => {
    const a = await prisma.user.create({ data: { authSubject: `${prefix}-a`, role: 'ADMIN' } })
    const b = await prisma.user.create({ data: { authSubject: `${prefix}-b` } })
    const ownerA = getOwnerContext({ id: a.id, role: 'ADMIN', email: null })
    const ownerB = getOwnerContext({ id: b.id, role: 'USER', email: null })
    const aGoal = await saveGoal(ownerA, goalInput)
    const bGoal = await saveGoal(ownerB, {
      ...goalInput,
      name: 'Another athlete goal',
      distanceMeters: 42195,
    })
    for (const distanceMeters of [83501.125, 161000]) {
      expect((await saveGoal(ownerA, { ...goalInput, distanceMeters })).distanceMeters).toBe(
        distanceMeters,
      )
    }
    expect((await listGoals(ownerA)).map((goal) => goal.id)).not.toContain(bGoal.id)
    expect((await listGoals(ownerB)).map((goal) => goal.id)).toEqual([bGoal.id])
    await expect(getGoal(ownerA, bGoal.id)).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(saveGoal(ownerA, goalInput, bGoal.id)).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )
    await expect(archiveGoal(ownerA, bGoal.id, true)).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )
    await expect(deleteGoal(ownerA, bGoal.id)).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(listGoals({ userId: b.id })).rejects.toBeInstanceOf(InvalidOwnerContextError)
    await expect(saveGoal(ownerA, { ...goalInput, userId: b.id })).rejects.toThrow()
    await expect(saveGoal(ownerA, goalInput, '')).rejects.toThrow()
    const volume = await saveGoal(ownerA, {
      ...goalInput,
      type: 'VOLUME',
      measurementWindow: 'MONTH',
    })
    const consistency = await saveGoal(ownerA, {
      ...goalInput,
      type: 'CONSISTENCY',
      durationWeeks: 8,
      distanceMeters: null,
      targetCount: 4,
      measurementWindow: 'WEEK',
    })
    expect(await getGoal(ownerA, volume.id)).toMatchObject({
      measurementWindow: 'MONTH',
      type: 'VOLUME',
    })
    expect(await getGoal(ownerA, consistency.id)).toMatchObject({
      targetCount: 4,
      distanceMeters: null,
    })

    await archiveGoal(ownerA, aGoal.id, true)
    expect((await getGoal(ownerA, aGoal.id)).archived).toBe(true)
    await archiveGoal(ownerA, aGoal.id, false)
    await saveGoal(
      ownerA,
      { ...goalInput, type: 'PERFORMANCE', name: 'Updated', targetTimeSeconds: 600 },
      aGoal.id,
    )
    expect(await getGoal(ownerA, aGoal.id)).toMatchObject({
      name: 'Updated',
      archived: false,
      targetTimeSeconds: 600,
    })
    await prisma.athleteProfile.create({
      data: {
        userId: a.id,
        defaultTrainingDaysPerWeek: 4,
        defaultAvailableWeekdays: [0, 1, 3, 5],
        preferredTimezone: 'Asia/Tokyo',
      },
    })
    const draftA = await createPlanDraft(ownerA, { goalId: aGoal.id })
    const custom = {
      sessionsPerWeek: 2,
      availableWeekdays: [2, 4],
      maxSessionMinutes: 50,
      startDate: '2027-01-01',
      timezone: 'Asia/Tokyo',
    }
    const draftB = await createPlanDraft(ownerA, { goalId: aGoal.id, constraints: custom })
    expect((await getPlanDraft(ownerA, draftA.id)).constraints).toMatchObject({
      sessionsPerWeek: 4,
      availableWeekdays: [0, 1, 3, 5],
    })
    await updatePlanDraftConstraints(
      ownerA,
      draftB.id,
      {
        ...custom,
        sessionsPerWeek: 1,
        availableWeekdays: [6],
      },
      draftB.version,
    )
    expect((await getPlanDraft(ownerA, draftA.id)).constraints.sessionsPerWeek).toBe(4)
    expect(
      (await prisma.athleteProfile.findUniqueOrThrow({ where: { userId: a.id } }))
        .defaultTrainingDaysPerWeek,
    ).toBe(4)
    await prisma.athleteProfile.update({
      where: { userId: a.id },
      data: { defaultTrainingDaysPerWeek: 3 },
    })
    expect((await getPlanDraft(ownerA, draftA.id)).constraints.sessionsPerWeek).toBe(4)
    expect((await getGoal(ownerA, aGoal.id)).name).toBe('Updated')
    await expect(createPlanDraft(ownerA, { goalId: bGoal.id })).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )
    await expect(getPlanDraft(ownerB, draftA.id)).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(
      updatePlanDraftConstraints(ownerB, draftA.id, custom, draftA.version),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(deleteGoal(ownerA, aGoal.id)).rejects.toBeInstanceOf(GoalInUseError)
    // Bypass services to prove the composite owner FK, not only query filtering.
    await expect(
      prisma.planDraft.create({
        data: { userId: a.id, goalId: bGoal.id, ...custom, startDate: null },
      }),
    ).rejects.toMatchObject({ code: 'P2003' })
    const removable = await saveGoal(ownerA, goalInput)
    await deleteGoal(ownerA, removable.id)
    await expect(getGoal(ownerA, removable.id)).rejects.toBeInstanceOf(OwnedResourceNotFoundError)

    getCurrentUser.mockResolvedValue(null)
    expect((await saveGoalAction(goalInput)).success).toBe(false)
    expect((await archiveGoalAction(bGoal.id, true)).success).toBe(false)
    expect((await deleteGoalAction(bGoal.id)).success).toBe(false)
    getCurrentUser.mockResolvedValue({ id: a.id, role: 'ADMIN', email: null })
    expect(await saveGoalAction(goalInput, bGoal.id)).toEqual({
      success: false,
      error: 'Goal not found.',
    })
    expect(await archiveGoalAction(bGoal.id, true)).toEqual({
      success: false,
      error: 'Goal not found.',
    })
    expect(await deleteGoalAction(bGoal.id)).toEqual({ success: false, error: 'Goal not found.' })
    expect((await saveGoalAction({ ...goalInput, userId: b.id })).success).toBe(false)
    expect((await getGoal(ownerB, bGoal.id)).name).toBe('Another athlete goal')
  }, 30000)
})
