import { adaptiveMacroFixture } from '@/server/plans/exchange/fixtures'
import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({
  isVerifiedCurrentUser: () => true,
  getCurrentUser: vi.fn().mockResolvedValue(null),
  AccountUnavailableError: class extends Error {},
}))
import { getPrismaClient } from '@/server/db/client'
import { getOwnerContext, type OwnerContext } from '@/server/authorization/ownership'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { defaultExportConsent } from '@/lib/plan-export'
import type { GoalInput } from '@/lib/goals'
import { exchangeRequestSchema, type ExchangeRequest } from '@/schemas/plan-exchange.v1'
import { readGoalFeasibilityContext, GoalFeasibilityError } from './feasibility'
import { saveGoal, saveGoalWithReceipt } from './goals'
import { createPlanDraft, updatePlanDraftConstraints } from '@/server/plans/drafts'
import { openPlanExport, issuePlanExport } from '@/server/plans/exchange/export'
import { previewPlanImport } from '@/server/plans/exchange/import'
import { approvePlanImport } from '@/server/plans/exchange/approve'
import {
  saveGeneratedPlan,
  validateGeneratedPlan,
  approvePlanDraft,
  createPlanRefreshDraft,
  getPlanRevision,
} from '@/server/plans/revisions'
import { definitionFixture } from '@/server/plans/fixtures'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import { saveGoalAction } from '@/app/(auth)/(app)/goals/actions'
import { evaluateGoalFeasibility } from '@/lib/goal-feasibility'
import { seedRecordedAssessment } from '@/server/plans/assessment/preplan.integration.fixtures'

const requested = process.env.npm_lifecycle_event === 'test:db'
if (requested) config()
const enabled =
  requested &&
  ['test', 'development'].includes(process.env.APP_DATABASE_ENV ?? '') &&
  !!process.env.DATABASE_URL &&
  !!process.env.DIRECT_URL &&
  !process.env.VERCEL_ENV
if (requested && !enabled) throw new Error('Isolated development/test database required')

describe.skipIf(!enabled)('RUN-97 live owner-scoped feasibility throughout plan lifecycle', () => {
  let prisma: PrismaClient
  const prefix = `run97-${randomUUID()}`
  const today = healthLocalDay(new Date().toISOString(), 'UTC')
  const start = addHealthDays(today, 1)
  const constraints = {
    sessionsPerWeek: 3,
    availableWeekdays: [0, 1, 2, 3, 4, 5, 6],
    maxSessionMinutes: 90,
    startDate: start,
    timezone: 'UTC',
  }
  const goal: GoalInput = {
    name: 'Synthetic endurance goal',
    type: 'COMPLETION',
    distanceMeters: 42195,
    targetTimeSeconds: null,
    targetCount: null,
    measurementWindow: null,
    durationWeeks: null,
    surface: 'ANY',
    elevationGainM: null,
  }
  beforeAll(async () => {
    prisma = await getPrismaClient()
  }, 30000)
  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
    await prisma.$disconnect()
  })
  it('keeps a browser-local deadline current without a profile choice and prefers a saved zone when present', async () => {
    const owner = await athlete()
    await prisma.athleteProfile.update({
      where: { userId: owner.userId },
      data: { preferredTimezone: null },
    })
    const now = new Date('2027-01-01T01:00:00Z')
    const context = await readGoalFeasibilityContext(owner, undefined, {
      now,
      browserTimezone: 'America/New_York',
    })
    expect(context.today).toBe('2026-12-31')
    expect(evaluateGoalFeasibility({ ...goal, distanceMeters: 5000 }, context).status).not.toBe(
      'blocked',
    )
    await prisma.athleteProfile.update({
      where: { userId: owner.userId },
      data: { preferredTimezone: 'Asia/Tokyo' },
    })
    expect(
      (
        await readGoalFeasibilityContext(owner, undefined, {
          now,
          browserTimezone: 'America/New_York',
        })
      ).today,
    ).toBe('2027-01-01')
  })
  async function athlete(background?: 'new_runner' | 'currently_training') {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-${randomUUID()}` } })
    await prisma.athleteProfile.create({
      data: {
        userId: user.id,
        preferredTimezone: 'UTC',
        measurementSystem: 'IMPERIAL',
        runningBackground: background,
      },
    })
    return getOwnerContext({ id: user.id, role: 'USER', email: null })
  }
  it('uses only the owner’s recent activity of any sport before requiring a new assessment', async () => {
    const owner = await athlete()
    const other = await athlete()
    const account = `synthetic-${randomUUID()}`
    await prisma.integrationConnection.create({
      data: {
        userId: owner.userId,
        provider: 'GARMIN',
        authMethod: 'API_KEY',
        status: 'CONNECTED',
        externalAccountId: account,
      },
    })
    const startedAt = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const activity = await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'GARMIN',
        garminAccountId: account,
        sportType: 'CYCLING',
        startedAt,
        listStartedAt: startedAt,
        totalMs: BigInt(1200000),
      },
    })
    const current = await readGoalFeasibilityContext(owner)
    expect(current.evidence.daysSinceLastRecordedActivity).toBe(1)
    expect(evaluateGoalFeasibility({ ...goal, distanceMeters: 5000 }, current)).toMatchObject({
      status: 'insufficient_evidence',
      assessmentRecommendation: 'not_indicated',
    })
    const foreign = await readGoalFeasibilityContext(other)
    expect(foreign.evidence.daysSinceLastRecordedActivity).toBeNull()
    expect(
      evaluateGoalFeasibility({ ...goal, distanceMeters: 5000 }, foreign).assessmentRecommendation,
    ).toBe('optional_easy_session')
    const saved = await saveGoal(owner, { ...goal, distanceMeters: 5000 })
    const draft = await createPlanDraft(owner, { goalId: saved.id, constraints })
    await expect(
      issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: { startDate: start, endDate: addHealthDays(today, 14) },
        consent: defaultExportConsent,
      }),
    ).resolves.toMatchObject({ requestId: expect.any(String) })
    const stale = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000)
    await prisma.activity.update({
      where: { id: activity.id },
      data: { startedAt: stale, listStartedAt: stale },
    })
    const older = await readGoalFeasibilityContext(owner)
    expect(older.evidence.daysSinceLastRecordedActivity).toBe(15)
    expect(
      evaluateGoalFeasibility({ ...goal, distanceMeters: 5000 }, older).assessmentRecommendation,
    ).toBe('optional_easy_session')
  })
  it('creates a request for another goal after yesterday’s recorded assessment', async () => {
    const owner = await athlete()
    const firstGoal = await saveGoal(owner, { ...goal, name: 'First goal', distanceMeters: 5000 })
    const prior = await seedRecordedAssessment(prisma, owner, firstGoal.id)
    if (!prior.activityId) throw new Error('Expected a recorded assessment activity')
    const startedAt = new Date(Date.now() - 24 * 60 * 60 * 1000)
    await prisma.activity.update({
      where: { id: prior.activityId },
      data: { startedAt, listStartedAt: startedAt },
    })
    const secondGoal = await saveGoal(owner, { ...goal, name: 'Second goal', distanceMeters: 5000 })
    const draft = await createPlanDraft(owner, { goalId: secondGoal.id, constraints })
    await expect(
      issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: { startDate: start, endDate: addHealthDays(today, 14) },
        consent: defaultExportConsent,
      }),
    ).resolves.toMatchObject({ requestId: expect.any(String) })
    expect(
      await prisma.goalAssessment.count({
        where: { userId: owner.userId, setup: { goalId: secondGoal.id } },
      }),
    ).toBe(0)
  })
  async function legacyGoal(owner: OwnerContext, horizon = 21) {
    return prisma.goal.create({
      data: {
        ...goal,
        userId: owner.userId,
        targetDate: new Date(addHealthDays(today, horizon)),
        name: 'Synthetic legacy goal',
      },
    })
  }
  async function requestFor(owner: OwnerContext, goalId: string) {
    await seedRecordedAssessment(prisma, owner, goalId)
    const draft = await createPlanDraft(owner, {
      goalId,
      constraints: { ...constraints, eventDate: addHealthDays(today, 21) },
    })
    const artifact = await issuePlanExport(owner, {
      draftId: draft.id,
      expectedVersion: draft.version,
      allowedDetailWindow: { startDate: start, endDate: addHealthDays(today, 14) },
      consent: defaultExportConsent,
    })
    return exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
  }
  function proposal(request: ExchangeRequest) {
    return {
      schemaVersion: request.schemaVersion,
      requestId: request.requestId,
      draftVersion: request.draft.version,
      mode: 'initial',
      macroPlan: adaptiveMacroFixture(request.draft.constraints.startDate ?? start),
      detailWindow: request.allowedDetailWindow,
      workouts: [
        {
          workoutId: randomUUID(),
          scheduledDate: addHealthDays(today, 2),
          definition: definitionFixture,
        },
      ],
    }
  }
  const commandFor = (request: ExchangeRequest, goalId: string) => ({
    goalId,
    draftId: request.draft.draftId,
    requestId: request.requestId,
  })
  const distanceDefinition = (distanceMeters: number): WorkoutDefinition => ({
    ...definitionFixture,
    steps: [
      { type: 'step', termination: { type: 'distance', distanceMeters }, target: { type: 'free' } },
    ],
  })

  it('distinguishes the legacy BEGINNER default from an explicit novice and preserves profile preferences', async () => {
    const owner = await athlete()
    expect((await readGoalFeasibilityContext(owner)).background).toBe('unknown')
    const saved = await saveGoal(owner, goal)
    expect(saved.distanceMeters).toBe(42195)
    const reported = await saveGoalWithReceipt(owner, goal, undefined, 'en-US', 'new_runner')
    await expect(
      createPlanDraft(owner, {
        goalId: reported.value.id,
        constraints: { ...constraints, eventDate: addHealthDays(today, 21) },
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    await saveGoalWithReceipt(
      owner,
      { ...goal, distanceMeters: 5000 },
      undefined,
      'en-US',
      'new_runner',
    )
    expect(
      await prisma.athleteProfile.findUnique({ where: { userId: owner.userId } }),
    ).toMatchObject({
      runningBackground: 'new_runner',
      measurementSystem: 'IMPERIAL',
      preferredTimezone: 'UTC',
    })
  })
  it('exports, imports and saves a safe initial plan starting today without weakening history or same-day load checks', async () => {
    const owner = await athlete('new_runner')
    const other = await athlete()
    const saved = await saveGoal(owner, {
      ...goal,
      distanceMeters: 5000,
    })
    await seedRecordedAssessment(prisma, owner, saved.id)
    const draft = await createPlanDraft(owner, {
      goalId: saved.id,
      constraints: { ...constraints, startDate: today },
    })
    const artifact = await issuePlanExport(owner, {
      draftId: draft.id,
      expectedVersion: draft.version,
      allowedDetailWindow: { startDate: today, endDate: addHealthDays(today, 13) },
      consent: defaultExportConsent,
    })
    const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
    const response = proposal(request)
    response.macroPlan.startDate = today
    response.workouts[0].scheduledDate = today
    response.workouts[0].definition = distanceDefinition(15000)
    const command = commandFor(request, saved.id)
    const extreme = await previewPlanImport(owner, command, JSON.stringify(response))
    expect(extreme.valid).toBe(false)
    if (!extreme.valid) expect(extreme.errors[0].code).toBe('plan_progression')
    response.workouts[0].definition = distanceDefinition(3000)
    const text = JSON.stringify(response)
    expect((await previewPlanImport(other, command, text)).valid).toBe(false)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(`${addHealthDays(today, 1)}T12:00:00Z`))
      expect((await previewPlanImport(owner, command, text)).valid).toBe(false)
    } finally {
      vi.useRealTimers()
    }
    const preview = await previewPlanImport(owner, command, text)
    if (!preview.valid) throw new Error(JSON.stringify(preview.errors))
    const result = await approvePlanImport(
      owner,
      {
        ...command,
        approve: true,
        acknowledgedWarningIds: preview.preview.warnings.map((warning) => warning.id),
      },
      text,
    )
    if (!result.approved) throw new Error('Same-day plan was not approved')
    const original = await getPlanRevision(owner, result.planId, result.revisionId)
    expect(original.workouts[0].scheduledDate.toISOString().slice(0, 10)).toBe(today)
    const refresh = await createPlanRefreshDraft(owner, {
      planId: result.planId,
      baseRevisionId: result.revisionId,
    })
    await expect(
      issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: request.allowedDetailWindow,
        consent: defaultExportConsent,
      }),
    ).resolves.toMatchObject({ requestId: expect.any(String) })
    const changed = await saveGeneratedPlan(
      owner,
      { draftId: refresh.id, expectedVersion: refresh.version },
      {
        schemaVersion: 2,
        macroPlan: response.macroPlan,
        detailWindow: response.detailWindow,
        workouts: response.workouts.map((workout) => ({
          ...workout,
          cancelled: false,
          definition: distanceDefinition(2500),
        })),
      },
    )
    await expect(
      validateGeneratedPlan(owner, { draftId: changed.id, expectedVersion: changed.version }),
    ).resolves.toMatchObject({ state: 'VALIDATED' })
    expect(await getPlanRevision(owner, result.planId, result.revisionId)).toEqual(original)
    expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
  })
  it('blocks impossible target units and out-of-range frequency through direct goal services', async () => {
    const owner = await athlete('currently_training')
    await expect(
      saveGoal(owner, { ...goal, type: 'PERFORMANCE', distanceMeters: 5000, targetTimeSeconds: 1 }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    await expect(
      saveGoal(owner, {
        ...goal,
        type: 'CONSISTENCY',
        durationWeeks: 8,
        distanceMeters: null,
        targetCount: 8,
        measurementWindow: 'WEEK',
      }),
    ).rejects.toThrow()
    expect(await prisma.goal.count({ where: { userId: owner.userId } })).toBe(0)
  })
  it('rejects a 10-minute 5 km on create/edit and rechecks legacy targets at every plan gate', async () => {
    const owner = await athlete('currently_training')
    const performance = {
      ...goal,
      type: 'PERFORMANCE' as const,
      distanceMeters: 5000,
      targetTimeSeconds: 600,
      durationWeeks: null,
    }
    await expect(saveGoal(owner, performance)).rejects.toBeInstanceOf(GoalFeasibilityError)
    const saved = await saveGoal(owner, { ...performance, targetTimeSeconds: 900 })
    await expect(saveGoal(owner, performance, saved.id)).rejects.toBeInstanceOf(
      GoalFeasibilityError,
    )
    expect(
      (await prisma.goal.findUniqueOrThrow({ where: { id: saved.id } })).targetTimeSeconds,
    ).toBe(900)
    const request = await requestFor(owner, saved.id)
    const response = proposal(request)
    const generated = await saveGeneratedPlan(
      owner,
      { draftId: request.draft.draftId, expectedVersion: request.draft.version },
      {
        schemaVersion: 2,
        macroPlan: response.macroPlan,
        detailWindow: response.detailWindow,
        workouts: response.workouts.map((workout) => ({ ...workout, cancelled: false })),
      },
    )
    const validated = await validateGeneratedPlan(owner, {
      draftId: generated.id,
      expectedVersion: generated.version,
    })
    // Simulate a goal saved before this distance-aware rule existed.
    await prisma.goal.update({ where: { id: saved.id }, data: { targetTimeSeconds: 600 } })
    await expect(
      openPlanExport(owner, { goalId: saved.id }, { initialOnly: true }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    await expect(createPlanDraft(owner, { goalId: saved.id, constraints })).rejects.toBeInstanceOf(
      GoalFeasibilityError,
    )
    await expect(
      issuePlanExport(owner, {
        draftId: validated.id,
        expectedVersion: validated.version,
        allowedDetailWindow: request.allowedDetailWindow,
        consent: defaultExportConsent,
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    const command = commandFor(request, saved.id)
    const text = JSON.stringify(response)
    const preview = await previewPlanImport(owner, command, text)
    expect(preview.valid).toBe(false)
    if (!preview.valid) expect(preview.errors[0].code).toBe('goal_feasibility')
    expect((await approvePlanImport(owner, { ...command, approve: true }, text)).approved).toBe(
      false,
    )
    await expect(
      approvePlanDraft(owner, {
        draftId: validated.id,
        expectedVersion: validated.version,
        expectedRevisionId: null,
        approve: true,
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    expect(await prisma.planRevision.count({ where: { userId: owner.userId } })).toBe(0)
    expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
  })
  it('rechecks legacy targets on wizard entry, direct draft creation and prompt export despite submitted LLM background', async () => {
    const owner = await athlete()
    const old = await legacyGoal(owner)
    const request = await requestFor(owner, old.id)
    await prisma.athleteProfile.update({
      where: { userId: owner.userId },
      data: { runningBackground: 'new_runner' },
    })
    await expect(
      openPlanExport(owner, { goalId: old.id }, { initialOnly: true }),
    ).resolves.toMatchObject({ mode: 'initial' })
    await expect(
      createPlanDraft(owner, {
        goalId: old.id,
        constraints: { ...constraints, eventDate: addHealthDays(today, 21) },
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    await expect(
      issuePlanExport(owner, {
        draftId: request.draft.draftId,
        expectedVersion: request.draft.version,
        allowedDetailWindow: request.allowedDetailWindow,
        consent: defaultExportConsent,
        background: { experience: 'currently_training', firstWorkoutEver: false },
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    expect(
      await prisma.planExchangeRequest.count({ where: { draftId: request.draft.draftId } }),
    ).toBe(1)
  })
  it('rejects stale/manual response and final approval after current background changes, without publishing or mutating a draft', async () => {
    const owner = await athlete()
    const old = await legacyGoal(owner)
    const request = await requestFor(owner, old.id)
    const text = JSON.stringify(proposal(request))
    const command = commandFor(request, old.id)
    const before = await prisma.planDraft.findUnique({ where: { id: request.draft.draftId } })
    await prisma.athleteProfile.update({
      where: { userId: owner.userId },
      data: { runningBackground: 'new_runner' },
    })
    const preview = await previewPlanImport(owner, command, text)
    expect(preview.valid).toBe(false)
    if (!preview.valid) expect(preview.errors[0].code).toBe('goal_feasibility')
    const approval = await approvePlanImport(owner, { ...command, approve: true }, text)
    expect(approval.approved).toBe(false)
    expect(await prisma.planDraft.findUnique({ where: { id: request.draft.draftId } })).toEqual(
      before,
    )
    expect(await prisma.planRevision.count({ where: { userId: owner.userId } })).toBe(0)
    expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
  })
  it('rechecks already validated direct drafts before approval', async () => {
    const owner = await athlete()
    const old = await legacyGoal(owner)
    const request = await requestFor(owner, old.id)
    const response = proposal(request)
    const content = {
      ...response,
      workouts: response.workouts.map((w) => ({ ...w, cancelled: false })),
    }
    const generated = await saveGeneratedPlan(
      owner,
      { draftId: request.draft.draftId, expectedVersion: request.draft.version },
      {
        schemaVersion: 2,
        macroPlan: content.macroPlan,
        detailWindow: content.detailWindow,
        workouts: content.workouts,
      },
    )
    const validated = await validateGeneratedPlan(owner, {
      draftId: generated.id,
      expectedVersion: generated.version,
    })
    await prisma.athleteProfile.update({
      where: { userId: owner.userId },
      data: { runningBackground: 'new_runner' },
    })
    await expect(
      approvePlanDraft(owner, {
        draftId: validated.id,
        expectedVersion: validated.version,
        expectedRevisionId: null,
        approve: true,
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    expect(await prisma.planRevision.count({ where: { userId: owner.userId } })).toBe(0)
  })
  it('does not bypass a legacy issued novice report when the new profile field is still unknown', async () => {
    const owner = await athlete()
    const old = await legacyGoal(owner)
    const request = await requestFor(owner, old.id)
    // Simulate an immutable pre-RUN-97 request, whose explicit report predates
    // the nullable profile field. Response/LLM assessment text cannot waive it.
    const legacy = exchangeRequestSchema.parse({
      ...request,
      requestId: randomUUID(),
      trainingContext: {
        ...request.trainingContext,
        athleteReport: {
          experience: 'new_runner',
          firstWorkoutEver: null,
          provenance: {
            source: 'ATHLETE',
            quality: 'reported',
            observedAt: request.generatedAt,
            period: { startDate: request.athleteLocalDate, endDate: request.athleteLocalDate },
          },
        },
      },
    })
    await prisma.planExchangeRequest.create({
      data: {
        id: legacy.requestId,
        userId: owner.userId,
        goalId: old.id,
        draftId: legacy.draft.draftId,
        draftVersion: legacy.draft.version,
        schemaVersion: legacy.schemaVersion,
        generatedAt: new Date(legacy.generatedAt),
        snapshot: legacy,
      },
    })
    await expect(
      openPlanExport(owner, { goalId: old.id }, { initialOnly: true }),
    ).resolves.toMatchObject({ mode: 'initial' })
    await expect(
      createPlanDraft(owner, {
        goalId: old.id,
        constraints: { ...constraints, eventDate: addHealthDays(today, 21) },
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    await expect(
      issuePlanExport(owner, {
        draftId: request.draft.draftId,
        expectedVersion: request.draft.version,
        allowedDetailWindow: request.allowedDetailWindow,
        consent: { ...defaultExportConsent, athleteReport: false },
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    const preview = await previewPlanImport(
      owner,
      commandFor(legacy, old.id),
      JSON.stringify(proposal(legacy)),
    )
    expect(preview.valid).toBe(false)
    if (!preview.valid) expect(preview.errors[0].code).toBe('goal_feasibility')
    const response = proposal(request)
    await prisma.planDraft.update({
      where: { id: request.draft.draftId },
      data: {
        state: 'VALIDATED',
        validatedGoalUpdatedAt: old.updatedAt,
        content: {
          schemaVersion: 2,
          macroPlan: response.macroPlan,
          detailWindow: response.detailWindow,
          workouts: response.workouts.map((w) => ({ ...w, cancelled: false })),
        },
      },
    })
    await expect(
      approvePlanDraft(owner, {
        draftId: request.draft.draftId,
        expectedVersion: request.draft.version,
        expectedRevisionId: null,
        approve: true,
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    // A current explicit profile preference takes priority over the old report.
    await prisma.athleteProfile.update({
      where: { userId: owner.userId },
      data: { runningBackground: 'currently_training' },
    })
    expect(
      (await previewPlanImport(owner, commandFor(legacy, old.id), JSON.stringify(proposal(legacy))))
        .valid,
    ).toBe(true)
  })
  it.each(['issued_snapshot', 'legacy_input'] as const)(
    'retains an explicit novice report from %s across a later privacy-redacted export',
    async (source) => {
      const owner = await athlete()
      const other = await athlete()
      const saved = await saveGoal(owner, {
        ...goal,
        distanceMeters: 5000,
      })
      await seedRecordedAssessment(prisma, owner, saved.id)
      const draft = await createPlanDraft(owner, { goalId: saved.id, constraints })
      const artifact = await issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: { startDate: start, endDate: addHealthDays(today, 14) },
        consent: defaultExportConsent,
        ...(source === 'legacy_input'
          ? { background: { experience: 'new_runner', firstWorkoutEver: null } }
          : {}),
      })
      const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      let redactedLegacy: ExchangeRequest | undefined
      if (source === 'issued_snapshot') {
        const legacy = exchangeRequestSchema.parse({
          ...request,
          requestId: randomUUID(),
          trainingContext: {
            ...request.trainingContext,
            athleteReport: {
              experience: 'new_runner',
              firstWorkoutEver: null,
              provenance: {
                source: 'ATHLETE',
                quality: 'reported',
                observedAt: request.generatedAt,
                period: { startDate: request.athleteLocalDate, endDate: request.athleteLocalDate },
              },
            },
          },
        })
        await prisma.planExchangeRequest.create({
          data: {
            id: legacy.requestId,
            userId: owner.userId,
            goalId: saved.id,
            draftId: draft.id,
            draftVersion: draft.version,
            schemaVersion: legacy.schemaVersion,
            generatedAt: new Date(legacy.generatedAt),
            snapshot: legacy,
          },
        })
        // Reproduce already-issued pre-fix redacted snapshots with no profile report.
        redactedLegacy = exchangeRequestSchema.parse({
          ...request,
          requestId: randomUUID(),
          consent: { ...request.consent, athleteReport: false },
        })
        await prisma.planExchangeRequest.create({
          data: {
            id: redactedLegacy.requestId,
            userId: owner.userId,
            goalId: saved.id,
            draftId: draft.id,
            draftVersion: draft.version,
            schemaVersion: redactedLegacy.schemaVersion,
            generatedAt: new Date(redactedLegacy.generatedAt),
            snapshot: redactedLegacy,
          },
        })
      }
      expect(
        (await prisma.athleteProfile.findUniqueOrThrow({ where: { userId: owner.userId } }))
          .runningBackground,
      ).toBe(source === 'legacy_input' ? 'new_runner' : null)
      const hiddenRequest =
        redactedLegacy ??
        exchangeRequestSchema.parse(
          JSON.parse(
            (
              await issuePlanExport(owner, {
                draftId: draft.id,
                expectedVersion: draft.version,
                allowedDetailWindow: request.allowedDetailWindow,
                consent: { ...defaultExportConsent, athleteReport: false },
              })
            ).json,
          ).request,
        )
      expect(hiddenRequest.trainingContext.athleteReport).toBeUndefined()
      expect(JSON.stringify(hiddenRequest)).not.toContain('new_runner')
      expect(
        (await readGoalFeasibilityContext(owner, undefined, { goalId: saved.id })).background,
      ).toBe('new_runner')
      expect(
        (await readGoalFeasibilityContext(other, undefined, { goalId: saved.id })).background,
      ).toBe('unknown')
      const response = proposal(hiddenRequest)
      response.workouts[0].definition = distanceDefinition(15000)
      const text = JSON.stringify(response)
      const command = commandFor(hiddenRequest, saved.id)
      const preview = await previewPlanImport(owner, command, text)
      expect(preview.valid).toBe(false)
      if (!preview.valid) expect(preview.errors[0].code).toBe('plan_progression')
      expect((await approvePlanImport(owner, { ...command, approve: true }, text)).approved).toBe(
        false,
      )
      const dbGoal = await prisma.goal.findUniqueOrThrow({ where: { id: saved.id } })
      await prisma.planDraft.update({
        where: { id: draft.id },
        data: {
          state: 'VALIDATED',
          validatedGoalUpdatedAt: dbGoal.updatedAt,
          content: {
            schemaVersion: 2,
            macroPlan: response.macroPlan,
            detailWindow: response.detailWindow,
            workouts: response.workouts.map((w) => ({ ...w, cancelled: false })),
          },
        },
      })
      await expect(
        approvePlanDraft(owner, {
          draftId: draft.id,
          expectedVersion: draft.version,
          expectedRevisionId: null,
          approve: true,
        }),
      ).rejects.toBeInstanceOf(GoalFeasibilityError)
      expect(await prisma.planRevision.count({ where: { userId: owner.userId } })).toBe(0)
      expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
      const nextExport = issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: request.allowedDetailWindow,
        consent: { ...defaultExportConsent, athleteReport: false },
        runningBackground: 'currently_training',
      })
      if (source === 'legacy_input') {
        await expect(nextExport).rejects.toMatchObject({ code: 'background_changed' })
      } else {
        expect((await nextExport).json).not.toContain('new_runner')
      }
      expect(
        (await prisma.athleteProfile.findUniqueOrThrow({ where: { userId: owner.userId } }))
          .runningBackground,
      ).toBe('new_runner')
      expect(
        (await prisma.athleteProfile.findUniqueOrThrow({ where: { userId: other.userId } }))
          .runningBackground,
      ).toBeNull()
    },
  )
  it('checks the replacement load and drops omitted editable runs outside the detail window', async () => {
    const owner = await athlete('new_runner')
    const tomorrow = addHealthDays(today, 1)
    const weekday = new Date(`${tomorrow}T00:00:00Z`).getUTCDay()
    const monday = addHealthDays(tomorrow, (8 - weekday) % 7)
    const schedule = {
      ...constraints,
      sessionsPerWeek: 4,
      maxSessionMinutes: null,
      startDate: monday,
    }
    const saved = await saveGoal(owner, {
      ...goal,
      distanceMeters: 5000,
    })
    await seedRecordedAssessment(prisma, owner, saved.id)
    const draft = await createPlanDraft(owner, { goalId: saved.id, constraints: schedule })
    const artifact = await issuePlanExport(owner, {
      draftId: draft.id,
      expectedVersion: draft.version,
      allowedDetailWindow: { startDate: monday, endDate: addHealthDays(monday, 13) },
      consent: defaultExportConsent,
    })
    const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
    const initial = proposal(request)
    initial.macroPlan.startDate = monday
    initial.workouts = [
      { workoutId: randomUUID(), scheduledDate: monday, definition: distanceDefinition(8000) },
      ...[8000, 8000, 8000, 6000].map((distance, index) => ({
        workoutId: randomUUID(),
        scheduledDate: addHealthDays(monday, 7 + index),
        definition: distanceDefinition(distance),
      })),
    ]
    const generated = await saveGeneratedPlan(
      owner,
      { draftId: draft.id, expectedVersion: draft.version },
      {
        schemaVersion: 2,
        macroPlan: initial.macroPlan,
        detailWindow: initial.detailWindow,
        workouts: initial.workouts.map((w) => ({ ...w, cancelled: false })),
      },
    )
    const validated = await validateGeneratedPlan(owner, {
      draftId: draft.id,
      expectedVersion: generated.version,
    })
    const approved = await approvePlanDraft(owner, {
      draftId: draft.id,
      expectedVersion: validated.version,
      expectedRevisionId: null,
      approve: true,
    })
    const before = await getPlanRevision(owner, approved.planId, approved.id)
    const refresh = await createPlanRefreshDraft(owner, {
      planId: approved.planId,
      baseRevisionId: approved.id,
    })
    const refreshArtifact = await issuePlanExport(owner, {
      draftId: refresh.id,
      expectedVersion: refresh.version,
      allowedDetailWindow: {
        startDate: addHealthDays(monday, 2),
        endDate: addHealthDays(monday, 15),
      },
      consent: defaultExportConsent,
    })
    const refreshRequest = exchangeRequestSchema.parse(JSON.parse(refreshArtifact.json).request)
    if (refreshRequest.mode !== 'refresh') throw new Error('Expected a refresh request')
    const response = {
      schemaVersion: 2,
      requestId: refreshRequest.requestId,
      draftVersion: refreshRequest.draft.version,
      mode: 'refresh',
      baseRevisionId: approved.id,
      baseRevisionNumber: approved.revisionNumber,
      macroPlan: adaptiveMacroFixture(refreshRequest.currentApprovedRevision.macroPlan.startDate),
      detailWindow: refreshRequest.allowedDetailWindow,
      operations: [2, 3, 4, 5].map((day, index) => ({
        operation: 'create',
        workoutId: refreshRequest.allowedCreateWorkoutIds[index],
        scheduledDate: addHealthDays(monday, day),
        definition: distanceDefinition(8000),
      })),
    }
    const command = commandFor(refreshRequest, saved.id)
    const preview = await previewPlanImport(owner, command, JSON.stringify(response))
    expect(preview.valid).toBe(false)
    if (!preview.valid) {
      expect(['assessment_progression', 'plan_progression']).toContain(preview.errors[0].code)
      expect(preview.repairPrompt).toBeTruthy()
    }
    expect(
      (await approvePlanImport(owner, { ...command, approve: true }, JSON.stringify(response)))
        .approved,
    ).toBe(false)
    expect(await getPlanRevision(owner, approved.planId, approved.id)).toEqual(before)
    response.operations[3].definition = distanceDefinition(6000)
    const repaired = await previewPlanImport(owner, command, JSON.stringify(response))
    if (!repaired.valid) throw new Error(JSON.stringify(repaired.errors))
    const next = await approvePlanImport(
      owner,
      {
        ...command,
        approve: true,
        acknowledgedWarningIds: repaired.preview.warnings.map((w) => w.id),
      },
      JSON.stringify(response),
    )
    expect(next.approved).toBe(true)
    if (!next.approved) throw new Error('Refresh approval failed')
    expect((await getPlanRevision(owner, next.planId, next.revisionId)).workouts).toContainEqual(
      expect.objectContaining({ workoutId: initial.workouts[0].workoutId, cancelled: true }),
    )
    expect(await getPlanRevision(owner, approved.planId, approved.id)).toEqual(before)
    expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
  })
  it('persists a legacy novice report separately from AI consent and rejects extreme proposed workouts at import and approval', async () => {
    const owner = await athlete()
    const saved = await saveGoal(owner, {
      ...goal,
      distanceMeters: 5000,
    })
    await seedRecordedAssessment(prisma, owner, saved.id)
    const draft = await createPlanDraft(owner, { goalId: saved.id, constraints })
    const artifact = await issuePlanExport(owner, {
      draftId: draft.id,
      expectedVersion: draft.version,
      allowedDetailWindow: { startDate: start, endDate: addHealthDays(today, 14) },
      consent: { ...defaultExportConsent, athleteReport: false },
      runningBackground: 'new_runner',
    })
    const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
    expect(request.trainingContext.athleteReport).toBeUndefined()
    expect(artifact.json).not.toContain('new_runner')
    expect((await readGoalFeasibilityContext(owner)).background).toBe('new_runner')
    const response = proposal(request)
    response.workouts[0].definition = {
      ...definitionFixture,
      steps: [
        {
          type: 'step',
          termination: { type: 'distance', distanceMeters: 15000 },
          target: { type: 'free' },
        },
      ],
    }
    const command = commandFor(request, saved.id)
    const preview = await previewPlanImport(owner, command, JSON.stringify(response))
    expect(preview.valid).toBe(false)
    if (!preview.valid) {
      expect(preview.errors[0].code).toBe('plan_progression')
      expect(preview.repairPrompt).toContain('keep the same goal and issued request')
    }
    expect(
      (await approvePlanImport(owner, { ...command, approve: true }, JSON.stringify(response)))
        .approved,
    ).toBe(false)
    const generated = await saveGeneratedPlan(
      owner,
      { draftId: draft.id, expectedVersion: draft.version },
      {
        schemaVersion: 2,
        macroPlan: response.macroPlan,
        detailWindow: response.detailWindow,
        workouts: response.workouts.map((w) => ({ ...w, cancelled: false })),
      },
    )
    await expect(
      validateGeneratedPlan(owner, { draftId: generated.id, expectedVersion: generated.version }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    // A draft validated by older code must also pass the current approval gate.
    const dbGoal = await prisma.goal.findUniqueOrThrow({ where: { id: saved.id } })
    await prisma.planDraft.update({
      where: { id: draft.id },
      data: { state: 'VALIDATED', validatedGoalUpdatedAt: dbGoal.updatedAt },
    })
    await expect(
      approvePlanDraft(owner, {
        draftId: draft.id,
        expectedVersion: generated.version,
        expectedRevisionId: null,
        approve: true,
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    expect(await prisma.planRevision.count({ where: { userId: owner.userId } })).toBe(0)
  })
  it('does not waive a novice deadline or invent fitness after one short completed assessment', async () => {
    const owner = await athlete('new_runner')
    const account = `synthetic-${randomUUID()}`
    await prisma.integrationConnection.create({
      data: {
        userId: owner.userId,
        provider: 'GARMIN',
        authMethod: 'API_KEY',
        status: 'REVOKED',
        externalAccountId: account,
      },
    })
    const observed = new Date(addHealthDays(today, -1) + 'T01:00:00Z')
    await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'GARMIN',
        garminAccountId: account,
        sportType: 'RUNNING',
        startedAt: observed,
        listStartedAt: observed,
        distanceMeters: 3000,
        elapsedMs: BigInt(900000),
      },
    })
    const context = await readGoalFeasibilityContext(owner)
    expect(context.evidence).toMatchObject({
      recentRuns: 1,
      longestRunMeters: 3000,
      fastestPaceSecondsPerKm: 300,
      pairedHeartRateBpm: null,
    })
    const saved = await saveGoal(owner, goal)
    await expect(
      createPlanDraft(owner, {
        goalId: saved.id,
        constraints: { ...constraints, eventDate: addHealthDays(today, 21) },
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
  })
  it('preserves approved historical revisions when a legacy goal becomes blocked on its next update', async () => {
    const owner = await athlete()
    const old = await legacyGoal(owner, 210)
    const request = await requestFor(owner, old.id)
    const response = proposal(request)
    const generated = await saveGeneratedPlan(
      owner,
      { draftId: request.draft.draftId, expectedVersion: request.draft.version },
      {
        schemaVersion: 2,
        macroPlan: response.macroPlan,
        detailWindow: response.detailWindow,
        workouts: response.workouts.map((w) => ({ ...w, cancelled: false })),
      },
    )
    const validated = await validateGeneratedPlan(owner, {
      draftId: generated.id,
      expectedVersion: generated.version,
    })
    const revision = await approvePlanDraft(owner, {
      draftId: validated.id,
      expectedVersion: validated.version,
      expectedRevisionId: null,
      approve: true,
    })
    const before = await getPlanRevision(owner, revision.planId, revision.id)
    await prisma.athleteProfile.update({
      where: { userId: owner.userId },
      data: { runningBackground: 'new_runner' },
    })
    await prisma.goal.update({
      where: { id: old.id },
      data: { targetDate: new Date(addHealthDays(today, 7)) },
    })
    await expect(
      createPlanRefreshDraft(owner, { planId: revision.planId, baseRevisionId: revision.id }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    expect(await getPlanRevision(owner, revision.planId, revision.id)).toEqual(before)
  })
  it('keeps schedule frequency consistent and persists explicit background atomically', async () => {
    const owner = await athlete()
    const saved = await saveGoal(owner, {
      ...goal,
      type: 'CONSISTENCY',
      durationWeeks: 8,
      distanceMeters: null,
      targetCount: 4,
      measurementWindow: 'WEEK',
    })
    await expect(
      createPlanDraft(owner, {
        goalId: saved.id,
        constraints: { ...constraints, availableWeekdays: [1, 3, 5] },
      }),
    ).rejects.toBeInstanceOf(GoalFeasibilityError)
    const availableWeekdays = [1, 2, 3, 5]
    const draft = await createPlanDraft(owner, {
      goalId: saved.id,
      constraints: { ...constraints, availableWeekdays },
    })
    await updatePlanDraftConstraints(
      owner,
      draft.id,
      { ...constraints, availableWeekdays },
      draft.version,
      'returning_runner',
    )
    expect((await readGoalFeasibilityContext(owner)).background).toBe('returning_runner')
  })
  it('reads only owner observations and paired pace/HR/laps, with local-date boundaries and no default novice inference', async () => {
    const owner = await athlete()
    const other = await athlete('currently_training')
    const account = `synthetic-${randomUUID()}`
    await prisma.integrationConnection.create({
      data: {
        userId: other.userId,
        provider: 'GARMIN',
        authMethod: 'API_KEY',
        status: 'REVOKED',
        externalAccountId: account,
      },
    })
    for (let day = 1; day <= 3; day++) {
      const activity = await prisma.activity.create({
        data: {
          userId: other.userId,
          sourceProvider: 'GARMIN',
          garminAccountId: account,
          sportType: 'RUNNING',
          startedAt: new Date(addHealthDays(today, -day) + 'T01:00:00Z'),
          listStartedAt: new Date(addHealthDays(today, -day) + 'T01:00:00Z'),
          distanceMeters: 35000,
          elapsedMs: BigInt(12000000),
          avgHrBpm: 145,
        },
      })
      await prisma.activityLap.create({
        data: {
          userId: other.userId,
          activityId: activity.id,
          lapIndex: 0,
          sourceRecordType: 'FIT_LAP',
          distanceMeters: 1000,
          elapsedMs: BigInt(360000),
          avgHrBpm: 140,
        },
      })
    }
    const empty = await readGoalFeasibilityContext(owner)
    expect(empty.evidence.recentRuns).toBe(0)
    const recorded = await readGoalFeasibilityContext(other)
    expect(recorded.evidence).toMatchObject({
      recentRuns: 3,
      longestRunMeters: 35000,
      pairedHeartRateBpm: 145,
      lapCount: 3,
    })
    const admin = getOwnerContext({ id: other.userId, role: 'ADMIN', email: null })
    const saved = await saveGoal(owner, { ...goal, distanceMeters: 5000, durationWeeks: null })
    await expect(saveGoal(admin, { ...goal, name: 'Foreign change' }, saved.id)).rejects.toThrow(
      'not found',
    )
    expect(
      (
        await readGoalFeasibilityContext(owner, undefined, {
          now: new Date('2026-12-31T23:30:00Z'),
          timezone: 'Pacific/Kiritimati',
        })
      ).today,
    ).toBe('2027-01-01')
    expect((await saveGoalAction(goal)).success).toBe(false)
  })
})
