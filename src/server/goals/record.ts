import 'server-only'
import type { Goal } from '@prisma/client'
import { storedGoalFieldsSchema, type GoalRecord } from '@/lib/goals'

export function goalRecordFromRow(goal: Goal): GoalRecord {
  return {
    ...storedGoalFieldsSchema.parse({
      name: goal.name,
      type: goal.type,
      distanceMeters: goal.distanceMeters?.toNumber() ?? null,
      targetTimeSeconds: goal.targetTimeSeconds,
      targetCount: goal.targetCount,
      measurementWindow: goal.measurementWindow,
      durationWeeks: goal.durationWeeks,
      surface: goal.surface,
      elevationGainM: goal.elevationGainM,
    }),
    id: goal.id,
    archived: goal.archived,
    measurementStartedAt: goal.createdAt.toISOString(),
    needsMeasurementRepair:
      goal.type === 'CONSISTENCY' &&
      (goal.durationWeeks === null ||
        goal.measurementWindow !== 'WEEK' ||
        (goal.targetCount ?? 0) > 7),
    legacyTargetDate: goal.targetDate?.toISOString().slice(0, 10) ?? null,
  }
}
