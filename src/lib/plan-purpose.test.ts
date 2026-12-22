import { describe, expect, it } from 'vitest'
import { planPurposeSchema } from './plan-purpose'

describe('plan purpose', () => {
  it('requires a valid goal only for a goal-based plan', () => {
    const goalId = '00000000-0000-4000-8000-000000000001'
    expect(planPurposeSchema.safeParse({ kind: 'GOAL', goalId }).success).toBe(true)
    expect(planPurposeSchema.safeParse({ kind: 'GOAL' }).success).toBe(false)
    expect(planPurposeSchema.safeParse({ kind: 'GOAL', goalId: 'invalid' }).success).toBe(false)
    expect(planPurposeSchema.safeParse({ kind: 'RUNNING_FITNESS' }).success).toBe(true)
    expect(planPurposeSchema.safeParse({ kind: 'RUNNING_FITNESS', goalId }).success).toBe(false)
  })
})
