import { z } from 'zod'

/** The choice is fixed for the lifetime of a plan. */
export const planPurposeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('GOAL'), goalId: z.uuid() }),
  z.strictObject({ kind: z.literal('RUNNING_FITNESS') }),
])

export type PlanPurpose = z.infer<typeof planPurposeSchema>
export type PlanPurposeKind = PlanPurpose['kind']
