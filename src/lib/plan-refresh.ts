import { z } from 'zod'
import { planUuidSchema } from '@/schemas/plan-content.v1'

export const openRefreshSchema = z.strictObject({
  goalId: planUuidSchema.nullable(),
  planId: planUuidSchema,
  expectedRevisionId: planUuidSchema,
})
export type ApprovedPlanChoice = {
  id: string
  goalId: string | null
  goalName: string
  revisionId: string
  revisionNumber: number
  paused?: boolean
  pauseCleanupPending?: boolean
}
