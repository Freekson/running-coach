import { z } from 'zod'
import { planUuidSchema } from '@/schemas/plan-content.v1'

export const planNameSchema = z
  .string()
  .trim()
  .max(160)
  .transform((name) => name || null)
  .nullable()

export const renamePlanSchema = z.strictObject({
  planId: planUuidSchema,
  name: planNameSchema,
})
