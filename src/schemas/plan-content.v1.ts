import { z } from 'zod'
import { localDateSchema } from '@/lib/goals'
import { workoutDefinitionSchema } from './workout-definition.v1'

// PostgreSQL UUID identity is case-insensitive; normalize before comparing IDs.
export const planUuidSchema = z.uuid().toLowerCase()
export const scheduledPlanWorkoutSchema = z.strictObject({
  workoutId: planUuidSchema,
  scheduledDate: localDateSchema,
  definition: workoutDefinitionSchema,
  cancelled: z.boolean().default(false),
})
export const legacyMacroPlanSchema = z.strictObject({
  startDate: localDateSchema,
  endDate: localDateSchema,
  strategy: z.string().trim().min(1).max(10000),
  phases: z
    .array(
      z.strictObject({
        startDate: localDateSchema,
        endDate: localDateSchema,
        label: z.string().trim().min(1).max(160),
        notes: z.string().max(4000),
      }),
    )
    .min(1)
    .max(200),
})
const estimateSchema = z
  .strictObject({
    minWeeks: z.number().int().min(1).max(520),
    maxWeeks: z.number().int().min(1).max(520),
  })
  .refine((value) => value.minWeeks <= value.maxWeeks, 'Estimated duration must be ordered')
export const adaptiveMacroPlanSchema = z.strictObject({
  startDate: localDateSchema,
  strategy: z.string().trim().min(1).max(10000),
  estimatedHorizon: estimateSchema.nullable(),
  confidence: z.enum(['low', 'moderate', 'high', 'unknown']),
  unknowns: z.array(z.string().trim().min(1).max(1000)).max(20),
  phases: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(160),
        notes: z.string().max(4000),
        estimatedDuration: estimateSchema.nullable(),
        readinessCriteria: z.string().trim().min(1).max(2000),
      }),
    )
    .min(1)
    .max(30),
})
export const macroPlanSchema = z.union([legacyMacroPlanSchema, adaptiveMacroPlanSchema])
export function isLegacyMacro(
  macro: z.infer<typeof macroPlanSchema>,
): macro is z.infer<typeof legacyMacroPlanSchema> {
  return 'endDate' in macro
}
export const dateWindowSchema = z
  .strictObject({ startDate: localDateSchema, endDate: localDateSchema })
  .refine((window) => window.startDate <= window.endDate, {
    path: ['endDate'],
    message: 'Observation window must be ordered',
  })
export const planContentSchema = z.strictObject({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  macroPlan: macroPlanSchema,
  detailWindow: dateWindowSchema,
  workouts: z.array(scheduledPlanWorkoutSchema).max(200),
})
export type PlanContent = z.infer<typeof planContentSchema>
export type ScheduledPlanWorkout = z.infer<typeof scheduledPlanWorkoutSchema>
