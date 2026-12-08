import { z } from 'zod'

export const localDateSchema = z.iso.date().refine((value) => {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}, 'Enter a valid calendar date')

export const goalTypeSchema = z.enum(['PERFORMANCE', 'COMPLETION', 'VOLUME', 'CONSISTENCY'])
export const goalSurfaceSchema = z.enum(['ANY', 'ROAD', 'TRACK', 'TRAIL', 'TREADMILL'])
export const measurementWindowSchema = z.enum(['WEEK', 'MONTH', 'YEAR'])

const goalFieldsSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  type: goalTypeSchema,
  distanceMeters: z.number().positive().max(999_999_999).multipleOf(0.001).nullable(),
  targetTimeSeconds: z.number().int().positive().max(3_599_999).nullable(),
  targetCount: z.number().int().min(1).max(366).nullable(),
  measurementWindow: measurementWindowSchema.nullable(),
  durationWeeks: z.number().int().min(2).max(104).nullable().default(null),
  surface: goalSurfaceSchema,
  elevationGainM: z.number().int().min(0).max(1_000_000).nullable(),
})

function validateGoal(goal: z.infer<typeof goalFieldsSchema>, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [path], message })
  if (goal.type !== 'CONSISTENCY' && goal.distanceMeters === null)
    issue('distanceMeters', 'Enter a target distance')
  if (goal.type === 'CONSISTENCY' && goal.targetCount === null)
    issue('targetCount', 'Enter a target run count')
  if (goal.type === 'CONSISTENCY') {
    if (goal.measurementWindow !== 'WEEK')
      issue('measurementWindow', 'Consistency is measured weekly')
    if (goal.targetCount !== null && goal.targetCount > 7)
      issue('targetCount', 'Choose 1–7 runs per week')
    if (goal.durationWeeks === null)
      issue('durationWeeks', 'Choose a consistency duration in weeks')
  } else if (goal.durationWeeks !== null)
    issue('durationWeeks', 'Duration applies only to consistency goals')
  if (['VOLUME', 'CONSISTENCY'].includes(goal.type) && goal.measurementWindow === null)
    issue('measurementWindow', 'Choose a measurement window')
  if (goal.type !== 'PERFORMANCE' && goal.targetTimeSeconds !== null)
    issue('targetTimeSeconds', 'Target time applies only to performance goals')
  if (goal.type === 'PERFORMANCE' && goal.targetTimeSeconds === null)
    issue('targetTimeSeconds', 'Enter a target time for a performance goal')
  if (goal.type !== 'CONSISTENCY' && goal.targetCount !== null)
    issue('targetCount', 'Run count applies only to consistency goals')
  if (goal.type === 'CONSISTENCY' && (goal.distanceMeters !== null || goal.elevationGainM !== null))
    issue('distanceMeters', 'Consistency goals use run counts')
  if (['PERFORMANCE', 'COMPLETION'].includes(goal.type) && goal.measurementWindow !== null)
    issue('measurementWindow', 'Measurement windows apply to volume and consistency goals')
}

export const legacyGoalInputSchema = goalFieldsSchema
  .omit({ durationWeeks: true })
  .extend({ targetDate: localDateSchema.nullable() })
// Stored goals may need explicit measurement repair; reads must remain available.
export const storedGoalFieldsSchema = goalFieldsSchema
export const goalInputSchema = goalFieldsSchema.superRefine(validateGoal)

// Creation may omit the name; persisted goals and plan snapshots still require one.
export const goalCreationInputSchema = goalFieldsSchema
  .extend({ name: z.string().trim().max(160).default('') })
  .superRefine(validateGoal)

export type GoalInput = z.infer<typeof goalInputSchema>
export type GoalRecord = GoalInput & {
  id: string
  archived: boolean
  // Server-derived immutable Goal.createdAt; absent legacy boundaries cannot establish success.
  measurementStartedAt?: string
  legacyTargetDate?: string | null
  needsMeasurementRepair?: boolean
}
