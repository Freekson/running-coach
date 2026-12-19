import 'server-only'

type FeedbackIdentity = { workoutId: string; planId: string; updatedAt: Date }

/** Prefer the current pair, then this plan, then the latest saved activity feedback. */
export function preferredWorkoutFeedback<T extends FeedbackIdentity>(
  rows: T[],
  workoutId: string,
  planId: string,
): T | undefined {
  return rows.reduce<T | undefined>((previous, row) => {
    if (
      !previous ||
      (row.workoutId === workoutId && previous.workoutId !== workoutId) ||
      (row.workoutId !== workoutId &&
        previous.workoutId !== workoutId &&
        ((row.planId === planId && previous.planId !== planId) ||
          ((row.planId === planId) === (previous.planId === planId) &&
            (row.updatedAt > previous.updatedAt ||
              (row.updatedAt.getTime() === previous.updatedAt.getTime() &&
                row.workoutId < previous.workoutId)))))
    )
      return row
    return previous
  }, undefined)
}
