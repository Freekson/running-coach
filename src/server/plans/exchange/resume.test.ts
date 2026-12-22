import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const { transact } = vi.hoisted(() => ({ transact: vi.fn() }))
vi.mock('../transaction', async (original) => ({
  ...(await original<typeof import('../transaction')>()),
  planTransaction: transact,
}))
import {
  getOwnerContext,
  InvalidOwnerContextError,
  OwnedResourceNotFoundError,
} from '@/server/authorization/ownership'
import { PlanConflictError, PlanStateError, TerminalPlanError } from '../transaction'
import { constraintsFixture } from '../fixtures'
import { readPlanDraftResume } from './resume'

const owner = getOwnerContext({ id: 'athlete', role: 'USER', email: null })
const other = getOwnerContext({ id: 'different-admin', role: 'ADMIN', email: null })
const draftId = '00000000-0000-4000-8000-000000000001'
const goalId = '00000000-0000-4000-8000-000000000002'
const planId = '00000000-0000-4000-8000-000000000003'
const revisionId = '00000000-0000-4000-8000-000000000004'
const draft = {
  ...constraintsFixture,
  startDate: new Date(`${constraintsFixture.startDate}T00:00:00Z`),
  id: draftId,
  goalId,
  planId: null,
  baseRevisionId: null,
  version: 7,
  state: 'GENERATED',
  content: { marker: 'Saved generated content' },
}
const tx = {
  planDraft: { findFirst: vi.fn() },
  trainingPlan: { findFirst: vi.fn() },
  goal: { findFirst: vi.fn() },
  athleteProfile: { findUnique: vi.fn() },
}
beforeEach(() => {
  vi.resetAllMocks()
  transact.mockImplementation((fn) => fn(tx))
  tx.planDraft.findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId && where.id === draftId ? draft : null,
  )
  tx.goal.findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId && where.id === goalId && where.archived === false
      ? { name: 'Owned goal', targetDate: null }
      : null,
  )
  tx.athleteProfile.findUnique.mockResolvedValue({
    measurementSystem: 'IMPERIAL',
    runningBackground: 'new_runner',
  })
  tx.trainingPlan.findFirst.mockResolvedValue({
    id: planId,
    status: 'ACTIVE',
    currentRevisionId: revisionId,
  })
})
it('reads the exact selected owner draft and retains generated recovery content without creating anything', async () => {
  const result = await readPlanDraftResume(owner, { draftId, goalId, planId: null })
  expect(result.setup).toMatchObject({
    draftId,
    version: 7,
    constraints: constraintsFixture,
    mode: 'initial',
    measurementSystem: 'IMPERIAL',
    runningBackground: 'new_runner',
  })
  expect(JSON.parse(result.recoveryJson!)).toMatchObject({ id: draftId, content: draft.content })
  expect(tx.planDraft.findFirst).toHaveBeenCalledWith({
    where: { id: draftId, userId: owner.userId },
  })
})
it('resumes an owned fitness draft without a goal and rejects another owner', async () => {
  tx.planDraft.findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId && where.id === draftId ? { ...draft, goalId: null } : null,
  )
  const result = await readPlanDraftResume(owner, { draftId, goalId: null, planId: null })
  expect(result.goalId).toBeNull()
  expect(result.setup.goalName).toBe('Running fitness')
  expect(tx.goal.findFirst).not.toHaveBeenCalled()
  await expect(
    readPlanDraftResume(other, { draftId, goalId: null, planId: null }),
  ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
})
it('rejects forged contexts, another user including admins, wrong nested goals/plans and invalid IDs', async () => {
  await expect(
    readPlanDraftResume({ userId: owner.userId }, { draftId, goalId, planId: null }),
  ).rejects.toBeInstanceOf(InvalidOwnerContextError)
  await expect(
    readPlanDraftResume(other, { draftId, goalId, planId: null }),
  ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
  await expect(
    readPlanDraftResume(owner, { draftId, goalId: planId, planId: null }),
  ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
  await expect(readPlanDraftResume(owner, { draftId, goalId, planId })).rejects.toBeInstanceOf(
    OwnedResourceNotFoundError,
  )
  await expect(
    readPlanDraftResume(owner, { draftId: ['invalid'], goalId, planId: null }),
  ).rejects.toThrow()
  await expect(
    readPlanDraftResume(owner, { draftId: planId, goalId, planId: null }),
  ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
  expect(tx.athleteProfile.findUnique).not.toHaveBeenCalled()
})
it('rejects approved drafts and unavailable goals', async () => {
  tx.planDraft.findFirst.mockResolvedValueOnce({ ...draft, state: 'APPROVED' })
  await expect(
    readPlanDraftResume(owner, { draftId, goalId, planId: null }),
  ).rejects.toBeInstanceOf(PlanStateError)
  tx.goal.findFirst.mockResolvedValueOnce(null)
  await expect(
    readPlanDraftResume(owner, { draftId, goalId, planId: null }),
  ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
})
it('only resumes a refresh of its active parent at the current expected approved revision', async () => {
  tx.planDraft.findFirst.mockResolvedValue({ ...draft, planId, baseRevisionId: revisionId })
  expect(
    (await readPlanDraftResume(owner, { draftId, goalId, planId, expectedRevisionId: revisionId }))
      .setup.mode,
  ).toBe('refresh')
  await expect(
    readPlanDraftResume(owner, { draftId, goalId, planId, expectedRevisionId: goalId }),
  ).rejects.toBeInstanceOf(PlanConflictError)
  tx.trainingPlan.findFirst.mockResolvedValue({
    id: planId,
    status: 'ACTIVE',
    currentRevisionId: goalId,
  })
  await expect(readPlanDraftResume(owner, { draftId, goalId, planId })).rejects.toBeInstanceOf(
    PlanConflictError,
  )
  for (const status of ['CANCELED', 'COMPLETED']) {
    tx.trainingPlan.findFirst.mockResolvedValue({
      id: planId,
      status,
      currentRevisionId: revisionId,
    })
    await expect(readPlanDraftResume(owner, { draftId, goalId, planId })).rejects.toBeInstanceOf(
      TerminalPlanError,
    )
  }
})
