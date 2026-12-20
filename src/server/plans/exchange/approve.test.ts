import { createHash } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({ client: vi.fn(), preview: vi.fn() }))
vi.mock('@/server/db/client', () => ({ getPrismaClient: mocks.client }))
vi.mock('./import', () => ({ previewPlanImport: mocks.preview }))

import { getOwnerContext } from '@/server/authorization/ownership'
import { approvePlanImport, recoverPlanApproval } from './approve'
import { fixtureId } from './fixtures'

const owner = getOwnerContext({ id: fixtureId(900), role: 'USER', email: null })
const other = getOwnerContext({ id: fixtureId(901), role: 'ADMIN', email: null })
const input = { goalId: fixtureId(102), draftId: fixtureId(101), requestId: fixtureId(100) }
const text = '{"synthetic":"response"}'
const revision = { id: fixtureId(301), planId: fixtureId(300), revisionNumber: 2 }
const receipt = createHash('sha256')
  .update(JSON.stringify([input.requestId, text]))
  .digest('hex')
const findFirst = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId && where.id === input.draftId && where.goalId === input.goalId
      ? { approvalReceiptHash: receipt, approvedRevision: revision }
      : null,
  )
  mocks.client.mockResolvedValue({
    $transaction: (operation: (tx: unknown) => unknown) => operation({ planDraft: { findFirst } }),
  })
  mocks.preview.mockResolvedValue({ valid: false, errors: [], repairPrompt: null })
})

it('recovers the exact committed response without reapproving it', async () => {
  const expected = {
    approved: true,
    planId: revision.planId,
    revisionId: revision.id,
    revisionNumber: 2,
  }
  expect(await approvePlanImport(owner, { ...input, approve: true }, text)).toEqual(expected)
  expect(await recoverPlanApproval(owner, input, text)).toEqual(expected)
  expect(mocks.preview).not.toHaveBeenCalled()
  expect(findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        userId: owner.userId,
        goalId: input.goalId,
        id: input.draftId,
        state: 'APPROVED',
      }),
    }),
  )
})

it('never returns a receipt for another owner, draft, goal, request, or response', async () => {
  expect(await recoverPlanApproval(other, input, text)).toBeNull()
  expect(await recoverPlanApproval(owner, { ...input, goalId: fixtureId(103) }, text)).toBeNull()
  expect(await recoverPlanApproval(owner, { ...input, draftId: fixtureId(104) }, text)).toBeNull()
  expect(await recoverPlanApproval(owner, { ...input, requestId: fixtureId(105) }, text)).toBeNull()
  expect(await recoverPlanApproval(owner, input, text + ' ')).toBeNull()
  expect(await recoverPlanApproval(owner, input, 'x'.repeat(131073))).toBeNull()
  expect((await approvePlanImport(other, { ...input, approve: true }, text)).approved).toBe(false)
})

it('does not infer a receipt for an approval made before this migration', async () => {
  findFirst.mockResolvedValue({ approvalReceiptHash: null, approvedRevision: revision })
  expect(await recoverPlanApproval(owner, input, text)).toBeNull()
  expect((await approvePlanImport(owner, { ...input, approve: true }, text)).approved).toBe(false)
})
