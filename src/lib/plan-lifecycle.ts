import { z } from 'zod'
import { planUuidSchema } from '@/schemas/plan-content.v1'

export const planStatusSchema = z.enum(['ACTIVE', 'COMPLETED', 'CANCELED'])
export type PlanStatus = z.infer<typeof planStatusSchema>
export const endPlanSchema = z.strictObject({
  planId: planUuidSchema,
  expectedRevisionId: planUuidSchema,
  status: z.literal('CANCELED'),
  removeRemoteWorkouts: z.boolean(),
  confirm: z.literal(true),
})
export const deleteDraftSchema = z.strictObject({
  draftId: planUuidSchema,
  expectedVersion: z.number().int().nonnegative(),
  confirm: z.literal(true),
})
export const planCleanupSchema = z.strictObject({
  planId: planUuidSchema,
  expectedRevisionId: planUuidSchema,
  confirm: z.literal(true),
})
export type LifecycleActions = {
  onEnd: (input: z.infer<typeof endPlanSchema>) => Promise<LifecycleResult>
  onDelete: (input: z.infer<typeof deleteDraftSchema>) => Promise<LifecycleResult>
  onCleanup: (input: z.infer<typeof planCleanupSchema>) => Promise<LifecycleResult>
}
export type LifecycleResult = { success: true } | { success: false; error: string }
