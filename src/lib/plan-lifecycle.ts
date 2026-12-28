import { z } from 'zod'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import type { renamePlanSchema } from './plan-name'

export const planStatusSchema = z.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELED'])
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
export type PlanPause = { startDate: string; endDate: string | null }
export const deleteAssessmentSchema = z.strictObject({
  assessmentId: planUuidSchema,
  draftId: planUuidSchema.nullable(),
  confirm: z.literal(true),
})
export type LifecycleActions = {
  onRename?: (input: z.input<typeof renamePlanSchema>) => Promise<LifecycleResult>
  onEnd: (input: z.infer<typeof endPlanSchema>) => Promise<LifecycleResult>
  onPause?: (input: z.infer<typeof planCleanupSchema>) => Promise<LifecycleResult>
  onDelete: (input: z.infer<typeof deleteDraftSchema>) => Promise<LifecycleResult>
  onCleanup: (input: z.infer<typeof planCleanupSchema>) => Promise<LifecycleResult>
  onDeleteAssessment: (
    input: z.infer<typeof deleteAssessmentSchema>,
  ) => Promise<{ success: true; draftId: string | null } | { success: false; error: string }>
}
export type LifecycleResult = { success: true } | { success: false; error: string }
