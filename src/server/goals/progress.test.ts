import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'
import type { GoalRecord } from '@/lib/goals'

const db = vi.hoisted(() => ({
  goals: vi.fn(),
  rows: vi.fn(),
  profile: vi.fn(),
  connection: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
vi.mock('@/server/db/client', () => ({
  getPrismaClient: async () => ({
    goal: { findMany: db.goals },
    activity: { findMany: db.rows },
    athleteProfile: { findUnique: db.profile },
    integrationConnection: { findUnique: db.connection },
  }),
}))
import { getOwnerContext, InvalidOwnerContextError } from '@/server/authorization/ownership'
import { calculateGoalProgress, withGoalProgress, type GoalActivity } from './progress'
import { listGoalsWithProgress } from './goals'

const now = new Date('2026-11-14T06:00:00Z')
const goal: GoalRecord = {
  id: 'synthetic',
  name: 'An arbitrary distance',
  archived: false,
  type: 'PERFORMANCE',
  distanceMeters: 83501.125,
  targetTimeSeconds: 36000,
  targetCount: null,
  measurementWindow: null,
  durationWeeks: null,
  measurementStartedAt: '2026-01-01T00:00:00Z',
  legacyTargetDate: null,
  surface: 'ANY',
  elevationGainM: null,
}
const run: GoalActivity = {
  id: 'run',
  startedAt: new Date('2026-11-12T05:00:00Z'),
  sportType: 'RUNNING',
  surfaceType: 'TRAIL',
  distanceMeters: 83501.125,
  elapsedSeconds: 36500,
  elevationGainM: 2400,
}

it('recognizes a historical qualifying volume week without combining different weeks or counting pre-anchor runs', () => {
  const volume: GoalRecord = {
    ...goal,
    type: 'VOLUME',
    distanceMeters: 50000,
    targetTimeSeconds: null,
    measurementWindow: 'WEEK',
    measurementStartedAt: '2026-11-02T00:00:00Z',
  }
  const at = new Date('2026-11-23T12:00:00Z')
  const activity = (day: string, distanceMeters: number): GoalActivity => ({
    ...run,
    id: day,
    startedAt: new Date(`${day}T12:00:00Z`),
    distanceMeters,
  })
  const measure = (activities: GoalActivity[]) =>
    calculateGoalProgress(volume, activities, 'UTC', at, { includePastVolumePeriods: true })
  expect(measure([activity('2026-11-03', 50000)]).achieved).toBe(true)
  expect(measure([activity('2026-11-03', 25000), activity('2026-11-10', 25000)]).achieved).toBe(
    false,
  )
  expect(measure([activity('2026-10-31', 50000)]).achieved).toBe(false)
  expect(measure([activity('2026-11-24', 50000)]).achieved).toBe(false)
})
const calculate = (
  patch: Partial<GoalRecord> = {},
  runs: GoalActivity[] = [run],
  zone = 'UTC',
  at = now,
) => calculateGoalProgress({ ...goal, ...patch }, runs, zone, at)

describe('goal progress calculations', () => {
  it.each(['COMPLETION', 'PERFORMANCE', 'VOLUME', 'CONSISTENCY'] as const)(
    'fails closed for %s without a reliable tracking instant',
    (type) => {
      for (const measurementStartedAt of [undefined, 'invalid']) {
        expect(calculate({ type, measurementStartedAt })).toMatchObject({
          achieved: false,
          status: 'ACTIVE',
          runCount: 0,
          from: null,
        })
      }
    },
  )

  it.each(['COMPLETION', 'PERFORMANCE'] as const)(
    'excludes old and same-day pre-creation %s results in every display timezone',
    (type) => {
      const measurementStartedAt = '2026-11-12T05:00:00Z'
      const patch = { type, measurementStartedAt, targetTimeSeconds: 37000 }
      for (const zone of ['UTC', 'Asia/Tokyo', 'America/New_York']) {
        const earlier = [
          { ...run, id: 'old', startedAt: new Date('2026-11-11T05:00:00Z') },
          { ...run, id: 'same-day', startedAt: new Date('2026-11-12T04:59:59.999Z') },
        ]
        expect(calculate(patch, earlier, zone)).toMatchObject({
          achieved: false,
          status: 'ACTIVE',
          runCount: 0,
          bestTimeSeconds: null,
        })
        // Actual start, rather than insertion/import time, qualifies even on a later read.
        const future = { ...run, startedAt: new Date('2026-11-12T05:00:00.001Z') }
        expect(calculate(patch, [...earlier, future, future], zone)).toMatchObject({
          achieved: true,
          status: 'ACHIEVED',
          runCount: 1,
        })
        expect(calculate({ ...patch, distanceMeters: 100000 }, [future], zone).achieved).toBe(false)
        expect(calculate({ ...patch, archived: true }, earlier, zone).status).toBe('ARCHIVED')
      }
    },
  )

  it.each(['WEEK', 'MONTH'] as const)(
    'clips %s volume to the exact tracking instant and dedupes IDs for historical Plan periods too',
    (measurementWindow) => {
      const volume = {
        ...goal,
        type: 'VOLUME' as const,
        measurementWindow,
        distanceMeters: 10000,
        measurementStartedAt: '2026-11-09T05:00:00Z',
      }
      const old = {
        ...run,
        id: 'old',
        distanceMeters: 10000,
        startedAt: new Date('2026-11-09T04:59:59.999Z'),
      }
      const eligible = {
        ...run,
        distanceMeters: 5000,
        startedAt: new Date('2026-11-09T05:00:00.001Z'),
      }
      for (const includePastVolumePeriods of [false, true]) {
        expect(
          calculateGoalProgress(volume, [old, eligible, eligible], 'Asia/Tokyo', now, {
            includePastVolumePeriods,
          }),
        ).toMatchObject({
          distanceMeters: 5000,
          runCount: 1,
          achieved: false,
          percent: 50,
        })
      }
      const later = new Date('2027-01-01T00:00:00Z')
      expect(
        calculateGoalProgress(volume, [old], 'UTC', later, { includePastVolumePeriods: true })
          .achieved,
      ).toBe(false)
      expect(
        calculateGoalProgress(volume, [{ ...eligible, distanceMeters: 10000 }], 'UTC', later, {
          includePastVolumePeriods: true,
        }).achieved,
      ).toBe(true)
    },
  )

  it('excludes a Monday run before creation and requires the full consecutive duration', () => {
    const consistency: Partial<GoalRecord> = {
      type: 'CONSISTENCY',
      distanceMeters: null,
      targetTimeSeconds: null,
      measurementWindow: 'WEEK',
      targetCount: 1,
      durationWeeks: 2,
      measurementStartedAt: '2026-11-08T20:00:00Z', // Monday 05:00 in Tokyo
    }
    const activity = (id: string, start: string) => ({ ...run, id, startedAt: new Date(start) })
    const old = activity('old', '2026-11-08T19:59:59Z')
    const first = activity('first', '2026-11-09T01:00:00Z')
    const second = activity('second', '2026-11-16T01:00:00Z')
    const at = new Date('2026-11-22T15:00:00Z')
    expect(calculate(consistency, [old, second], 'Asia/Tokyo', at)).toMatchObject({
      from: '2026-11-09',
      completedWeeks: 1,
      achieved: false,
    })
    expect(calculate(consistency, [old, first, second], 'Asia/Tokyo', at)).toMatchObject({
      completedWeeks: 2,
      achieved: true,
    })
    expect(
      calculate(
        { ...consistency, measurementStartedAt: '2026-11-10T00:00:00Z' },
        [first, second],
        'Asia/Tokyo',
        at,
      ),
    ).toMatchObject({ from: '2026-11-16', achieved: false })
  })

  it('never establishes a target-distance result from a shorter run', () => {
    for (const distanceMeters of [2970, 2999.999])
      expect(
        calculate({ distanceMeters: 3000, targetTimeSeconds: 600 }, [
          { ...run, distanceMeters, elapsedSeconds: 599 },
        ]),
      ).toMatchObject({ achieved: false, status: 'ACTIVE', bestTimeSeconds: null })
    expect(
      calculate({ distanceMeters: 3000, targetTimeSeconds: 600 }, [
        { ...run, distanceMeters: 3000, elapsedSeconds: 599 },
      ]).achieved,
    ).toBe(true)
  })

  it.each([29, 57, 58, 99])(
    'keeps exactly %s percent without floating-point undercount',
    (percent) => {
      expect(
        calculate(
          {
            type: 'VOLUME',
            measurementWindow: 'MONTH',
            distanceMeters: 100000,
            targetTimeSeconds: null,
          },
          [{ ...run, distanceMeters: percent * 1000 }],
        ).percent,
      ).toBe(percent)
    },
  )

  it('uses best whole-run elapsed time without extrapolating longer runs or inventing a target', () => {
    expect(
      calculate({}, [
        run,
        { ...run, id: 'faster', elapsedSeconds: 35999 },
        { ...run, id: 'longer', distanceMeters: 161000, elapsedSeconds: 100 },
      ]),
    ).toMatchObject({
      bestTimeSeconds: 35999,
      achieved: true,
      status: 'ACHIEVED',
      percent: null,
    })
    expect(calculate().status).toBe('ACTIVE')
    expect(calculate({ targetTimeSeconds: null }).achieved).toBe(false)
    expect(calculate({}, [{ ...run, elapsedSeconds: null }]).bestTimeSeconds).toBeNull()
    expect(calculate({}, [])).toMatchObject({
      bestTimeSeconds: null,
      achieved: false,
      planCoverage: 'UNAVAILABLE',
    })
  })
  it('requires distance, selected surface and elevation on one completion run', () => {
    const patch: Partial<GoalRecord> = {
      type: 'COMPLETION',
      targetTimeSeconds: null,
      surface: 'TRAIL',
      elevationGainM: 2400,
    }
    expect(calculate(patch).achieved).toBe(true)
    for (const change of [
      { surfaceType: null },
      { surfaceType: 'ROAD' },
      { elevationGainM: null },
      { elevationGainM: 2399 },
      { distanceMeters: 83501 },
      { distanceMeters: null },
    ])
      expect(calculate(patch, [{ ...run, ...change }]).achieved).toBe(false)
  })
  it('requires complete consecutive weeks, counts a day once and uses the athlete-local anchor', () => {
    const patch: Partial<GoalRecord> = {
      type: 'CONSISTENCY',
      distanceMeters: null,
      targetTimeSeconds: null,
      targetCount: 1,
      measurementWindow: 'WEEK',
      durationWeeks: 2,
      measurementStartedAt: '2026-10-25T15:00:00Z',
    }
    const first = { ...run, startedAt: new Date('2026-10-25T15:00:00Z') }
    const second = { ...run, id: 'second', startedAt: new Date('2026-11-01T15:00:00Z') }
    expect(
      calculate(patch, [first, first], 'Asia/Tokyo', new Date('2026-11-01T15:00:00Z')),
    ).toMatchObject({ from: '2026-10-26', percent: 50, achieved: false })
    expect(
      calculate(patch, [first, second], 'Asia/Tokyo', new Date('2026-11-08T15:00:00Z')),
    ).toMatchObject({ percent: 100, achieved: true })
    expect(
      calculate(
        { ...patch, targetCount: 2 },
        [first, first, second, second],
        'Asia/Tokyo',
        new Date('2026-11-08T15:00:00Z'),
      ).achieved,
    ).toBe(false)
    expect(
      calculate(
        patch,
        [first, { ...second, elapsedSeconds: null }],
        'Asia/Tokyo',
        new Date('2026-11-08T15:00:00Z'),
      ).achieved,
    ).toBe(false)
  })
  it.each([
    ['MONTH', '2026-11-01', '2026-10-31T23:59:59Z'],
    ['YEAR', '2026-01-01', '2025-12-31T23:59:59Z'],
  ] as const)('sums only the calendar %s and caps its bar', (measurementWindow, from, outside) => {
    expect(
      calculate(
        { type: 'VOLUME', measurementWindow, targetTimeSeconds: null, distanceMeters: 100000 },
        [run, { ...run, id: 'second' }, { ...run, id: 'outside', startedAt: new Date(outside) }],
      ),
    ).toMatchObject({
      from,
      distanceMeters: 167002.25,
      achieved: true,
      percent: 100,
    })
  })
  it('handles fractional distances and cumulative elevation using the lower completion ratio', () => {
    expect(
      calculate(
        {
          type: 'VOLUME',
          measurementWindow: 'MONTH',
          targetTimeSeconds: null,
          distanceMeters: 0.3,
          elevationGainM: 100,
        },
        [
          { ...run, distanceMeters: 0.1, elevationGainM: 20 },
          { ...run, id: 'second', distanceMeters: 0.2, elevationGainM: 30 },
        ],
      ),
    ).toMatchObject({ distanceMeters: 0.3, percent: 50, achieved: false })
  })
  it('ignores legacy deadlines and excludes volume before goal creation', () => {
    const result = calculate(
      {
        type: 'VOLUME',
        targetTimeSeconds: null,
        distanceMeters: 100000,
        measurementWindow: 'MONTH',
        legacyTargetDate: '2026-10-31',
        measurementStartedAt: '2026-11-11T15:00:00Z',
      },
      [run, { ...run, id: 'earlier', startedAt: new Date('2026-11-11T14:59:59Z') }],
      'Asia/Tokyo',
    )
    expect(result).toMatchObject({
      from: '2026-11-12',
      through: '2026-11-14',
      runCount: 1,
      status: 'ACTIVE',
      daysRemaining: null,
    })
  })
  it('prefers achieved over overdue and archived over achieved', () => {
    const patch = { legacyTargetDate: '2026-11-13', targetTimeSeconds: 37000 }
    expect(calculate(patch).status).toBe('ACHIEVED')
    expect(calculate({ ...patch, archived: true })).toMatchObject({
      status: 'ARCHIVED',
      achieved: true,
    })
  })
  it('anchors volume at the local creation day across DST', () => {
    expect(
      calculate(
        {
          type: 'VOLUME',
          distanceMeters: 100000,
          measurementWindow: 'MONTH',
          measurementStartedAt: '2026-11-01T04:30:00Z',
        },
        [run],
        'America/New_York',
      ).from,
    ).toBe('2026-11-01')
  })
})

describe('owner-scoped progress reads', () => {
  const owner = getOwnerContext({
    id: '00000000-0000-4000-8000-000000000001',
    role: 'USER',
    email: null,
  })
  const other = getOwnerContext({
    id: '00000000-0000-4000-8000-000000000002',
    role: 'ADMIN',
    email: null,
  })
  beforeEach(() => {
    vi.clearAllMocks()
    db.goals.mockResolvedValue([
      {
        ...goal,
        distanceMeters: new Prisma.Decimal(goal.distanceMeters!),
        createdAt: new Date(goal.measurementStartedAt!),
        targetDate: null,
      },
    ])
    db.profile.mockResolvedValue({ preferredTimezone: 'Asia/Tokyo' })
    db.connection.mockResolvedValue({ externalAccountId: 'account-a' })
    db.rows.mockResolvedValue([
      {
        ...run,
        distanceMeters: new Prisma.Decimal(run.distanceMeters!),
        elapsedMs: BigInt(36500000),
        elevationGainMeters: new Prisma.Decimal(2400),
      },
    ])
  })
  it('shares future evidence across goals while applying each creation instant and deduping IDs', async () => {
    const later = { ...goal, id: 'later', measurementStartedAt: '2026-11-12T05:00:00.001Z' }
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    try {
      const first = { ...goal, type: 'COMPLETION' as const }
      const row = {
        ...run,
        distanceMeters: new Prisma.Decimal(run.distanceMeters!),
        elapsedMs: BigInt(36500000),
        elevationGainMeters: new Prisma.Decimal(2400),
      }
      db.rows.mockResolvedValue([row, row])
      const result = await withGoalProgress(
        owner,
        [first, later, { ...goal, id: 'another', targetTimeSeconds: 37000 }],
        now,
      )
      expect(result[0].progress).toMatchObject({ achieved: true, runCount: 1 })
      expect(result[1].progress).toMatchObject({ achieved: false, runCount: 0 })
      expect(result[2].progress).toMatchObject({ achieved: true, runCount: 1 })
      expect(db.rows.mock.calls[0][0].where.AND[1].startedAt.gte).toEqual(
        new Date(first.measurementStartedAt!),
      )
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('uses the browser fallback for local deadlines only when the profile has no preference', async () => {
    const at = new Date('2026-12-31T23:30:00Z')
    const deadline = { ...goal, legacyTargetDate: '2026-12-31' }
    db.rows.mockResolvedValue([])
    const preferred = await withGoalProgress(other, [deadline], at, undefined, 'America/New_York')
    expect(preferred[0].progress).toMatchObject({ timezone: 'Asia/Tokyo', daysRemaining: null })
    db.profile.mockResolvedValue(null)
    const fallback = await withGoalProgress(other, [deadline], at, undefined, 'America/New_York')
    expect(fallback[0].progress).toMatchObject({
      timezone: 'America/New_York',
      daysRemaining: null,
    })
    expect(db.profile.mock.calls[0][0].where).toEqual({ userId: other.userId })
  })
  it('keeps approved Plan measurement weeks stable after a profile timezone change', async () => {
    const volume: GoalRecord = {
      ...goal,
      type: 'VOLUME',
      distanceMeters: 50000,
      targetTimeSeconds: null,
      measurementWindow: 'WEEK',
    }
    db.rows.mockResolvedValue(
      ['2026-11-16T12:00:00Z', '2026-11-22T23:30:00Z'].map((start) => ({
        id: start,
        startedAt: new Date(start),
        sportType: 'RUNNING',
        surfaceType: 'ROAD',
        sourceProvider: 'MANUAL',
        sourceSportType: null,
        distanceMeters: new Prisma.Decimal(25000),
        elapsedMs: BigInt(7200000),
        elevationGainMeters: null,
      })),
    )
    const at = new Date('2026-11-23T12:00:00Z')
    for (const preferredTimezone of ['UTC', 'Europe/Berlin']) {
      db.profile.mockResolvedValue({ preferredTimezone })
      const [measured] = await withGoalProgress(owner, [volume], at, undefined, 'UTC', {
        includePastVolumePeriods: true,
        measurementTimezone: 'UTC',
      })
      expect(measured.progress).toMatchObject({ timezone: 'UTC', achieved: true })
    }
    const [liveGoal] = await withGoalProgress(owner, [volume], at, undefined, 'UTC', {
      includePastVolumePeriods: true,
    })
    expect(liveGoal.progress).toMatchObject({ timezone: 'Europe/Berlin', achieved: false })
  })
  it('bounds periodic goal queries to their earliest local start and final deadline', async () => {
    await withGoalProgress(
      owner,
      [
        {
          ...goal,
          type: 'VOLUME',
          targetTimeSeconds: null,
          measurementWindow: 'MONTH',
          legacyTargetDate: '2026-10-31',
        },
      ],
      now,
    )
    expect(db.rows.mock.calls[0][0].where.AND[1].startedAt).toEqual({
      gte: new Date('2026-10-31T15:00:00Z'),
      lte: now,
    })
  })

  it('reuses date formatters across large histories and multiple goals', async () => {
    db.rows.mockResolvedValue(
      Array.from({ length: 2000 }, (_, index) => ({
        ...run,
        id: String(index),
        distanceMeters: new Prisma.Decimal(5000),
        elapsedMs: BigInt(1000000),
        elevationGainMeters: null,
      })),
    )
    const formatter = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
    try {
      const result = await withGoalProgress(
        owner,
        Array.from({ length: 10 }, () => goal),
        now,
      )
      expect(result).toHaveLength(10)
      expect(formatter.mock.calls.length).toBeLessThan(2100)
    } finally {
      formatter.mockRestore()
    }
  })

  it('recognizes recorded Garmin surfaces on legacy rows and exposes unknown-surface exclusions', async () => {
    const surfaceGoal = { ...goal, surface: 'TRAIL' as const }
    db.rows.mockResolvedValue([
      {
        ...run,
        surfaceType: null,
        sourceProvider: 'GARMIN',
        sourceSportType: 'trail_running',
        distanceMeters: new Prisma.Decimal(run.distanceMeters!),
        elapsedMs: BigInt(36500000),
        elevationGainMeters: null,
      },
      {
        ...run,
        id: 'unknown',
        surfaceType: null,
        sourceProvider: 'GARMIN',
        sourceSportType: 'running',
        distanceMeters: new Prisma.Decimal(5000),
        elapsedMs: null,
        elevationGainMeters: null,
      },
    ])
    expect((await withGoalProgress(owner, [surfaceGoal], now))[0].progress).toMatchObject({
      runCount: 1,
      bestTimeSeconds: 36500,
      surfaceUnknownRunCount: 1,
    })
  })
  it.each([owner, other])(
    'scopes every read to the verified owner, including another ADMIN',
    async (context) => {
      const result = await listGoalsWithProgress(context, now)
      expect(db.goals.mock.calls[0][0].where).toEqual({ userId: context.userId })
      expect(db.profile.mock.calls[0][0].where).toEqual({ userId: context.userId })
      expect(db.connection.mock.calls[0][0].where.userId_provider.userId).toBe(context.userId)
      expect(db.rows.mock.calls[0][0]).toEqual({
        where: {
          AND: [
            {
              userId: context.userId,
              OR: [
                { sourceProvider: { not: 'GARMIN' } },
                { sourceProvider: 'GARMIN', garminAccountId: 'account-a' },
              ],
            },
            {
              sportType: 'RUNNING',
              startedAt: { gte: new Date(goal.measurementStartedAt!), lte: now },
              duplicateCandidatesAsFirst: { none: { userId: context.userId } },
              duplicateCandidatesAsSecond: { none: { userId: context.userId } },
            },
          ],
        },
        select: {
          id: true,
          startedAt: true,
          sportType: true,
          surfaceType: true,
          sourceProvider: true,
          sourceSportType: true,
          distanceMeters: true,
          elapsedMs: true,
          elevationGainMeters: true,
        },
      })
      expect(result[0].progress).toMatchObject({ bestTimeSeconds: 36500, timezone: 'Asia/Tokyo' })
      expect(JSON.stringify(result)).not.toContain('account-a')
    },
  )
  it('rejects forged or unauthenticated owners before querying', async () => {
    await expect(listGoalsWithProgress({ userId: other.userId })).rejects.toBeInstanceOf(
      InvalidOwnerContextError,
    )
    expect(db.goals).not.toHaveBeenCalled()
    expect(db.rows).not.toHaveBeenCalled()
  })
  it('falls back to UTC for invalid timezone and skips activity reads without goals', async () => {
    db.profile.mockResolvedValue({ preferredTimezone: 'invalid' })
    expect((await listGoalsWithProgress(owner, now))[0].progress.timezone).toBe('UTC')
    db.rows.mockClear()
    db.goals.mockResolvedValue([])
    expect(await listGoalsWithProgress(owner, now)).toEqual([])
    expect(db.rows).not.toHaveBeenCalled()
  })
})
