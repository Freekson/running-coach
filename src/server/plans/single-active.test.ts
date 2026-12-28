import { beforeEach, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))

import { getOwnerContext } from '@/server/authorization/ownership'
import { assertNoActivePlan } from './transaction'

const first = getOwnerContext({ id: 'first', role: 'USER', email: null })
const other = getOwnerContext({ id: 'other', role: 'USER', email: null })
const findFirst = vi.fn()
const tx = { trainingPlan: { findFirst } } as unknown as Prisma.TransactionClient

beforeEach(() => vi.resetAllMocks())

it('blocks a second active plan only for its owner', async () => {
  findFirst.mockImplementation(({ where }) =>
    where.userId === first.userId ? { id: 'plan', status: 'ACTIVE' } : null,
  )
  await expect(assertNoActivePlan(tx, first)).rejects.toThrow(/already have an active plan/i)
  await expect(assertNoActivePlan(tx, other)).resolves.toBeUndefined()
})

it('blocks a new plan while cancellation still needs remote removal', async () => {
  findFirst.mockResolvedValue({ id: 'plan', status: 'CANCELED' })
  await expect(assertNoActivePlan(tx, first)).rejects.toThrow(/finish canceling/i)
  expect(findFirst).toHaveBeenCalledWith({
    where: {
      userId: first.userId,
      OR: [
        { status: { in: ['ACTIVE', 'PAUSED'] } },
        { status: 'CANCELED', remoteCleanupRequested: true, remoteCleanupFinishedAt: null },
      ],
    },
    select: { id: true, status: true },
  })
})
