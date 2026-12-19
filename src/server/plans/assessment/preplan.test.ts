import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({ client: vi.fn(), context: vi.fn(), observation: vi.fn() }))
vi.mock('@/server/db/client', () => ({ getPrismaClient: mocks.client }))
vi.mock('./preplan-observation', async (original) => ({
  ...(await original<typeof import('./preplan-observation')>()),
  readPrePlanObservation: mocks.observation,
}))
vi.mock('@/server/goals/feasibility', async (original) => ({
  ...(await original<typeof import('@/server/goals/feasibility')>()),
  readGoalFeasibilityContext: mocks.context,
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
  goalId,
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
  status: 'SUPERSEDED',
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
  goalAssessment: { findFirst: vi.fn(), update: vi.fn() },
  workoutPublication: { findUnique: vi.fn() },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.client.mockResolvedValue({
    $transaction: (operation: (value: typeof tx) => unknown) => operation(tx),
  })
  mocks.context.mockResolvedValue({ background: 'unknown' })
  mocks.observation.mockResolvedValue(null)
  tx.goal.findFirst.mockResolvedValue({ id: goalId, archived: false })
  tx.planDraft.findFirst.mockImplementation(({ where }) =>
    where.userId === userId && where.id === selectedDraftId ? draft : null,
  )
  tx.goalAssessment.findFirst.mockResolvedValue(assessment)
  tx.workoutPublication.findUnique.mockResolvedValue(null)
  tx.goalAssessment.update.mockImplementation(({ data }) => ({ ...assessment, ...data }))
})

describe('assessment recovery and draft limits', () => {
  it('does not restart a saved skip during automatic setup', async () => {
    const skipped = { ...assessment, status: 'SKIPPED' }
    tx.goalAssessment.findFirst.mockResolvedValue(skipped)
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now),
    ).resolves.toEqual(skipped)
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it.each(['RECORDED', 'READY_TO_PLAN'])(
    'allows skipping %s without erasing the activity',
    async (status) => {
      const recorded = { ...assessment, status, activityId: 'activity-id' }
      tx.goalAssessment.findFirst.mockResolvedValue(recorded)
      tx.goalAssessment.update.mockImplementation(({ data }) => ({ ...recorded, ...data }))
      const result = await skipPrePlanAssessmentForGoal(owner, goalId)
      expect(result).toMatchObject({ status: 'SKIPPED', activityId: 'activity-id' })
      expect(tx.goalAssessment.update).toHaveBeenCalledWith({
        where: { userId_id: { userId, id: assessmentId } },
        data: { status: 'SKIPPED' },
      })
    },
  )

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
    ).rejects.toThrow(/shorten or skip/i)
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
        id: selectedDraftId,
        userId,
        goalId,
        planId: null,
        state: { not: 'APPROVED' },
      },
      select: { maxSessionMinutes: true },
    })
  })

  it('reschedules a missed over-limit assessment after its publication is reconciled', async () => {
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
    const updated = await startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now)
    expect(updated.scheduledDate.toISOString()).toBe('2026-12-20T00:00:00.000Z')
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(updated.definition)).durationSeconds.max,
    ).toBe(600)
    expect(updated.result).toMatchObject({
      assessmentSetup: { draftId: selectedDraftId, maxSessionMinutes: 10 },
      missedSessions: [expect.objectContaining({ id: assessmentId, date: '2026-12-18' })],
    })
  })

  it.each(['PUBLISHED', 'SUPERSEDED'])(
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
      errorCode: 'STALE_BASELINE_VERIFIED',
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
    ['an uncertain receipt', { status: 'UNCERTAIN' }],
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
  it('keeps the date and answer while applying the stricter owned draft limit', async () => {
    const result = await startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now)
    expect(result.id).toBe(assessmentId)
    expect(result.scheduledDate).toEqual(assessment.scheduledDate)
    expect(result.continuousRunning).toBe('yes')
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(result.definition)).durationSeconds.max,
    ).toBe(600)
    expect(result.result).toMatchObject({
      assessmentSetup: { draftId: selectedDraftId, maxSessionMinutes: 10 },
    })
  })

  it('keeps a run-walk assessment when the saved profile has changed', async () => {
    tx.goalAssessment.findFirst.mockResolvedValue({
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
    })
    const result = await startPrePlanAssessment(owner, { goalId, draftId: selectedDraftId }, now)
    const definition = workoutDefinitionSchema.parse(result.definition)
    expect(definition.steps.some((step) => step.type === 'repeat')).toBe(true)
    expect(estimateWorkout(definition).durationSeconds.max).toBe(600)
  })

  it('rejects a foreign or unavailable draft even when an assessment already exists', async () => {
    await expect(
      startPrePlanAssessment(owner, { goalId, draftId: otherDraftId }, now),
    ).rejects.toThrow()
    expect(tx.goalAssessment.update).not.toHaveBeenCalled()
  })

  it('does not change an assessment while an external write is unresolved', async () => {
    tx.workoutPublication.findUnique.mockResolvedValue({ status: 'UNCERTAIN' })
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
