import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({
  client: vi.fn(),
  context: vi.fn(),
  observation: vi.fn(),
  feasibility: vi.fn(),
}))
vi.mock('@/server/db/client', () => ({ getPrismaClient: mocks.client }))
vi.mock('./preplan-observation', async (original) => ({
  ...(await original<typeof import('./preplan-observation')>()),
  readPrePlanObservation: mocks.observation,
}))
vi.mock('@/server/goals/feasibility', async (original) => ({
  ...(await original<typeof import('@/server/goals/feasibility')>()),
  readGoalFeasibilityContext: mocks.context,
  assertGoalFeasible: mocks.feasibility,
}))

import { estimateWorkout } from '@/lib/workout-estimate'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { getOwnerContext } from '@/server/authorization/ownership'
import {
  publicationPayloadHash,
  publicationPayloadSchema,
} from '@/server/intervals/publication-contract'
import {
  preparePrePlanAssessmentPublication,
  getPrePlanAssessmentById,
  skipPrePlanAssessmentForGoal,
  startPrePlanAssessment,
} from './preplan'
import { updatePlanDraftConstraints } from '../drafts'
import { readApprovedPlanWorkout } from '../publication'

const userId = '00000000-0000-4000-8000-000000000901'
const goalId = '00000000-0000-4000-8000-000000000902'
const assessmentId = '00000000-0000-4000-8000-000000000903'
const originalDraftId = '00000000-0000-4000-8000-000000000904'
const selectedDraftId = '00000000-0000-4000-8000-000000000905'
const otherDraftId = '00000000-0000-4000-8000-000000000906'
const owner = getOwnerContext({ id: userId, role: 'USER', email: null })
const now = new Date('2026-12-19T12:00:00Z')
const assessment = {
  id: assessmentId,
  userId,
  setupId: assessmentId,
  setup: { goalId },
  status: 'PENDING',
  scheduledDate: new Date('2026-12-20T00:00:00Z'),
  timezone: 'UTC',
  continuousRunning: 'yes',
  definition: {
    schemaVersion: 1,
    name: 'Easy running assessment',
    sport: 'RUNNING',
    steps: [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 1200 },
        target: { type: 'free' },
      },
    ],
  },
  result: { assessmentSetup: { draftId: originalDraftId, maxSessionMinutes: 20 } },
}
const draft = {
  id: selectedDraftId,
  userId,
  goalId,
  planId: null,
  baseRevisionId: null,
  sessionsPerWeek: 3,
  availableWeekdays: [1, 3, 6],
  maxSessionMinutes: 10,
  startDate: null,
  timezone: 'UTC',
  version: 0,
  state: 'DRAFT',
}
const publishedPayload = publicationPayloadSchema.parse({
  localWorkoutId: assessmentId,
  revisionId: assessmentId,
  approved: true,
  cancelled: false,
  locked: false,
  workout: assessment.definition,
  schedule: { localDate: '2026-12-18', timeZone: 'UTC' },
})
const settledSuperseded = {
  status: 'FAILED',
  errorCode: 'OBSOLETE_INTENT',
  localWorkoutId: assessmentId,
  payload: publishedPayload,
  payloadHash: publicationPayloadHash(publishedPayload),
  lastConfirmedPayload: publishedPayload,
  pendingWrite: null,
  leaseToken: null,
}
const tx = {
  $queryRaw: vi.fn(),
  goal: { findFirst: vi.fn() },
  planDraft: { findFirst: vi.fn(), update: vi.fn() },
  planSetup: { create: vi.fn(), update: vi.fn() },
  goalAssessment: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
  athleteProfile: { findUnique: vi.fn() },
  trainingPlan: { findFirst: vi.fn() },
  workoutPublication: { findUnique: vi.fn() },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.client.mockResolvedValue({
    $transaction: (operation: (value: typeof tx) => unknown) => operation(tx),
    goalAssessment: tx.goalAssessment,
    planDraft: tx.planDraft,
  })
  mocks.context.mockResolvedValue({ background: 'unknown' })
  mocks.observation.mockResolvedValue(null)
  mocks.feasibility.mockResolvedValue({
    assessment: { assessmentRecommendation: 'optional_easy_session' },
    context: { background: 'unknown' },
  })
  tx.athleteProfile.findUnique.mockResolvedValue(null)
  tx.planSetup.create.mockResolvedValue({ id: assessmentId })
  tx.planSetup.update.mockResolvedValue({ id: assessmentId })
  tx.trainingPlan.findFirst.mockResolvedValue(null)
  tx.goal.findFirst.mockResolvedValue({ id: goalId, archived: false })
  tx.planDraft.findFirst.mockImplementation(({ where }) =>
    where.userId === userId &&
    (where.id === selectedDraftId || where.setups?.some?.id === assessmentId)
      ? draft
      : null,
  )
  tx.goalAssessment.findFirst.mockResolvedValue(assessment)
  tx.workoutPublication.findUnique.mockResolvedValue(null)
  tx.goalAssessment.update.mockImplementation(({ data }) => ({ ...assessment, ...data }))
})

describe('assessment recovery and draft limits', () => {
  it('resolves an assessment by ID only for its owner', async () => {
    const other = getOwnerContext({
      id: '00000000-0000-4000-8000-000000000999',
      role: 'USER',
      email: null,
    })
    tx.goalAssessment.findFirst.mockImplementation(({ where }) =>
      where.userId === userId && where.id === assessmentId ? assessment : null,
    )
    await expect(getPrePlanAssessmentById(owner, assessmentId)).resolves.toMatchObject({
      id: assessmentId,
      goalId,
    })
    await expect(getPrePlanAssessmentById(other, assessmentId)).rejects.toThrow()
  })
  it('creates a 20-minute assessment even if a shorter duration is submitted', async () => {
    tx.goal.findFirst.mockResolvedValue({
      id: goalId,
      archived: false,
      type: 'COMPLETION',
      distanceMeters: null,
      targetTimeSeconds: null,
      targetCount: null,
      measurementWindow: null,
    })
    tx.goalAssessment.findFirst.mockResolvedValue(null)
    tx.goalAssessment.create.mockImplementation(({ data }) => data)
    const result = await startPrePlanAssessment(owner, { goalId, maxSessionMinutes: 5 }, now)
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(result.definition)).durationSeconds.max,
    ).toBe(1200)
    expect(result.result).toMatchObject({ assessmentSetup: { maxSessionMinutes: 20 } })
  })

  it('rejects a draft limit shorter than the assessment without writing a workout', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue(null)
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).rejects.toThrow(/at least 20 minutes/)
    expect(tx.goalAssessment.create).not.toHaveBeenCalled()
  })

  it('does not restart a saved skip during automatic setup', async () => {
    const skipped = { ...assessment, status: 'SKIPPED' }
    tx.goalAssessment.findFirst.mockResolvedValue(skipped)
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).resolves.toEqual(skipped)
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it.each(['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'])(
    'rejects skipping an assessment already in %s',
    async (status) => {
      const recorded = { ...assessment, status, activityId: 'activity-id' }
      tx.goalAssessment.findFirst.mockResolvedValue(recorded)
      await expect(skipPrePlanAssessmentForGoal(owner, goalId)).rejects.toThrow(
        /complete your easy assessment/i,
      )
      expect(tx.goalAssessment.update).not.toHaveBeenCalled()
    },
  )

  it('keeps an earlier skip idempotent without changing the saved assessment', async () => {
    const skipped = { ...assessment, status: 'SKIPPED' }
    tx.goalAssessment.findFirst.mockResolvedValue(skipped)
    await expect(skipPrePlanAssessmentForGoal(owner, goalId)).resolves.toEqual(skipped)
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('allows an explicit skip before an assessment has been started', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue(null)
    tx.goalAssessment.create.mockImplementation(({ data }) => data)
    const skipped = await skipPrePlanAssessmentForGoal(owner, goalId, 'UTC', now)
    expect(skipped).toMatchObject({ userId, setupId: assessmentId, status: 'SKIPPED' })
    expect(tx.planSetup.create).toHaveBeenCalledWith({ data: { userId, goalId } })
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('rejects a different user before modifying an assessment', async () => {
    const other = getOwnerContext({
      id: '00000000-0000-4000-8000-000000000999',
      role: 'USER',
      email: null,
    })
    tx.goal.findFirst.mockImplementation(({ where }) =>
      where.userId === userId ? { id: goalId, archived: false } : null,
    )
    await expect(skipPrePlanAssessmentForGoal(other, goalId)).rejects.toThrow()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
    expect(tx.goalAssessment.create).not.toHaveBeenCalled()
  })

  it('rejects skipping a ready assessment with a usable observation', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue({ ...assessment, status: 'READY_TO_PLAN' })
    mocks.observation.mockResolvedValue({ activityId: 'activity-id' })
    await expect(skipPrePlanAssessmentForGoal(owner, goalId)).rejects.toThrow()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('rejects reducing a linked draft below its pending assessment', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue({
      ...assessment,
      result: { assessmentSetup: { draftId: selectedDraftId, maxSessionMinutes: 20 } },
    })
    await expect(
      updatePlanDraftConstraints(
        owner,
        selectedDraftId,
        {
          sessionsPerWeek: 3,
          availableWeekdays: [1, 3, 6],
          maxSessionMinutes: 10,
          startDate: null,
          timezone: 'UTC',
        },
        0,
      ),
    ).rejects.toThrow(/complete the pending assessment/i)
    expect(tx.planDraft.update).not.toHaveBeenCalled()
  })

  it('blocks publication when the current owned draft has become shorter', async () => {
    tx.$queryRaw.mockResolvedValue([])
    tx.goalAssessment.findFirst.mockResolvedValue({
      ...assessment,
      result: { assessmentSetup: { draftId: selectedDraftId, maxSessionMinutes: 20 } },
    })
    await expect(
      readApprovedPlanWorkout(tx as unknown as Prisma.TransactionClient, owner, assessmentId),
    ).resolves.toBeNull()
    expect(tx.planDraft.findFirst).toHaveBeenCalledWith({
      where: {
        userId,
        setups: { some: { id: assessmentId, userId } },
        planId: null,
        state: { not: 'APPROVED' },
      },
      select: { maxSessionMinutes: true },
    })
  })

  it('reschedules a missed over-limit assessment without shortening it', async () => {
    let current = {
      ...assessment,
      scheduledDate: new Date('2026-12-18T00:00:00Z'),
      result: { assessmentSetup: { draftId: selectedDraftId, maxSessionMinutes: 20 } },
    }
    tx.goalAssessment.findFirst.mockImplementation(() => current)
    tx.workoutPublication.findUnique.mockResolvedValue(settledSuperseded)
    tx.goalAssessment.update.mockImplementation(({ data }) => {
      current = { ...current, ...data }
      return current
    })
    const saved = await preparePrePlanAssessmentPublication(
      owner,
      {
        goalId,
        assessmentId,
        selectedDate: '2026-12-20',
        expectedDate: '2026-12-18',
      },
      now,
    )
    expect(saved.assessmentId).not.toBe(assessmentId)
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).rejects.toThrow(/at least 20 minutes/)
    expect(current.scheduledDate.toISOString()).toBe('2026-12-20T00:00:00.000Z')
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(current.definition)).durationSeconds.max,
    ).toBe(1200)
    expect(current.result).toMatchObject({
      missedSessions: [expect.objectContaining({ id: assessmentId, date: '2026-12-18' })],
    })
  })

  it.each(['SUCCESS', 'FAILED'])(
    'keeps the assessment identity when a %s remote workout is still upcoming',
    async (status) => {
      const futurePayload = {
        ...publishedPayload,
        schedule: { localDate: '2026-12-25', timeZone: 'UTC' },
      }
      tx.goalAssessment.findFirst.mockResolvedValue({
        ...assessment,
        scheduledDate: new Date('2026-12-18T00:00:00Z'),
      })
      tx.workoutPublication.findUnique.mockResolvedValue({
        ...settledSuperseded,
        status,
        payload: futurePayload,
        payloadHash: publicationPayloadHash(futurePayload),
        lastConfirmedPayload: futurePayload,
      })
      const saved = await preparePrePlanAssessmentPublication(
        owner,
        { goalId, assessmentId, selectedDate: '2026-12-20', expectedDate: '2026-12-18' },
        now,
      )
      expect(saved.assessmentId).toBe(assessmentId)
      const data = tx.goalAssessment.update.mock.calls[0][0].data
      expect(data.id).toBeUndefined()
      expect(data.result.missedSessions[0]).toMatchObject({ date: '2026-12-18' })
      expect(data.result.missedSessions[0].id).not.toBe(assessmentId)
    },
  )

  it('reschedules after confirmed absence while retaining the provider identity', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue({
      ...assessment,
      scheduledDate: new Date('2026-12-18T00:00:00Z'),
    })
    tx.workoutPublication.findUnique.mockResolvedValue({
      ...settledSuperseded,
      lastConfirmedPayload: { ...publishedPayload, cancelled: true },
    })
    const saved = await preparePrePlanAssessmentPublication(
      owner,
      { goalId, assessmentId, selectedDate: '2026-12-20', expectedDate: '2026-12-18' },
      now,
    )
    expect(saved.assessmentId).toBe(assessmentId)
  })

  it('retains the provider identity after an older confirmed baseline is verified', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue({
      ...assessment,
      scheduledDate: new Date('2026-12-18T00:00:00Z'),
    })
    tx.workoutPublication.findUnique.mockResolvedValue({
      ...settledSuperseded,
      errorCode: 'OBSOLETE_BASELINE_VERIFIED',
      lastConfirmedPayload: {
        ...publishedPayload,
        schedule: { localDate: '2026-12-17', timeZone: 'UTC' },
      },
    })
    const saved = await preparePrePlanAssessmentPublication(
      owner,
      { goalId, assessmentId, selectedDate: '2026-12-20', expectedDate: '2026-12-18' },
      now,
    )
    expect(saved.assessmentId).toBe(assessmentId)
  })

  it.each([
    ['an unresolved legacy write', { status: 'FAILED', pendingWrite: { kind: 'LEGACY' } }],
    ['a pending write', { pendingWrite: { kind: 'LEGACY' } }],
    ['an active lease', { leaseToken: '00000000-0000-4000-8000-000000000999' }],
    ['a missing confirmed payload', { lastConfirmedPayload: null }],
    ['an invalid confirmed payload', { lastConfirmedPayload: {} }],
    [
      'a different confirmed payload',
      {
        lastConfirmedPayload: {
          ...publishedPayload,
          schedule: { localDate: '2026-12-17', timeZone: 'UTC' },
        },
      },
    ],
    ['a mismatched intent', { payload: { ...publishedPayload, cancelled: true } }],
  ])('does not reschedule a missed assessment with %s', async (_label, overrides) => {
    tx.goalAssessment.findFirst.mockResolvedValue({
      ...assessment,
      scheduledDate: new Date('2026-12-18T00:00:00Z'),
    })
    tx.workoutPublication.findUnique.mockResolvedValue({ ...settledSuperseded, ...overrides })
    await expect(
      preparePrePlanAssessmentPublication(
        owner,
        { goalId, assessmentId, selectedDate: '2026-12-20', expectedDate: '2026-12-18' },
        now,
      ),
    ).rejects.toThrow()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })
})

describe('resuming an assessment for another draft', () => {
  it('does not shorten an assessment to fit another draft', async () => {
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).rejects.toThrow(/at least 20 minutes/)
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('does not move an assessment from its existing draft to another draft', async () => {
    tx.planDraft.findFirst.mockResolvedValue({ ...draft, maxSessionMinutes: 20 })
    const runWalk = {
      ...assessment,
      definition: {
        ...assessment.definition,
        steps: [
          {
            type: 'repeat',
            count: 10,
            steps: [
              {
                type: 'step',
                termination: { type: 'time', durationSeconds: 60 },
                target: { type: 'free' },
              },
              {
                type: 'step',
                termination: { type: 'time', durationSeconds: 60 },
                target: { type: 'free' },
              },
            ],
          },
        ],
      },
    }
    tx.goalAssessment.findFirst.mockResolvedValue(runWalk)
    tx.goalAssessment.update.mockImplementation(({ data }) => ({ ...runWalk, ...data }))
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).rejects.toThrow()
    expect(tx.planSetup.update).not.toHaveBeenCalled()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('rejects a foreign or unavailable draft even when an assessment already exists', async () => {
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: otherDraftId }, now),
    ).rejects.toThrow()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('does not change an assessment while an external write is unresolved', async () => {
    tx.planDraft.findFirst.mockResolvedValue({ ...draft, maxSessionMinutes: 20 })
    tx.goalAssessment.findFirst.mockResolvedValue({
      ...assessment,
      result: { assessmentSetup: { maxSessionMinutes: 20 } },
    })
    tx.workoutPublication.findUnique.mockResolvedValue({
      status: 'FAILED',
      pendingWrite: { kind: 'LEGACY' },
    })
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).rejects.toThrow()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('does not rewrite a past assessment when the new cap is shorter', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue({
      ...assessment,
      scheduledDate: new Date('2026-12-18T00:00:00Z'),
    })
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).rejects.toThrow()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })
})
