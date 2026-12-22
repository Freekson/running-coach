import 'server-only'

import { addHealthDays } from '@/lib/health-history'
import { estimateWorkout } from '@/lib/workout-estimate'
import type { JsonPath, PreviewSession, TrainingWarning } from '@/lib/plan-import'
import type { ExchangeResponse } from '@/schemas/plan-exchange.v1'
import type { WorkoutDefinition, WorkoutNode } from '@/schemas/workout-definition.v1'

export const LOAD_METHOD_VERSION = 'recorded-load-v1' as const
export type LoadWorkout = {
  workoutId: string
  scheduledDate: string
  definition: WorkoutDefinition
  path: JsonPath
}

function intervalVolume(
  nodes: WorkoutNode[],
  inRepeat = false,
): { seconds: number; meters: number } {
  let seconds = 0
  let meters = 0
  for (const node of nodes) {
    if (node.type === 'repeat') {
      const child = intervalVolume(node.steps, inRepeat || node.count > 1)
      seconds += node.count * child.seconds
      meters += node.count * child.meters
    } else if (inRepeat && node.target.type !== 'free') {
      if (node.termination.type === 'time') seconds += node.termination.durationSeconds
      if (node.termination.type === 'distance') meters += node.termination.distanceMeters
    }
  }
  return { seconds, meters }
}

export function previewSession(workout: LoadWorkout): PreviewSession {
  const intervals = intervalVolume(workout.definition.steps)
  return {
    workoutId: workout.workoutId,
    scheduledDate: workout.scheduledDate,
    path: workout.path,
    estimate: estimateWorkout(workout.definition),
    intervalSeconds: intervals.seconds,
    intervalMeters: intervals.meters,
  }
}

/** Request-relative, deterministic and provider-neutral. Never reads records or saves a plan. */
export function reviewTrainingLoad(response: ExchangeResponse, workouts: LoadWorkout[]) {
  const sessions = workouts.filter((w) => w.definition.sport === 'RUNNING').map(previewSession)
  const weeks = Array.from(
    {
      length:
        Math.ceil(
          (Date.parse(response.detailWindow.endDate) -
            Date.parse(response.detailWindow.startDate)) /
            604800000,
        ) + 1,
    },
    (_, index) => {
      const startDate = addHealthDays(response.detailWindow.startDate, index * 7)
      const endDate = [addHealthDays(startDate, 6), response.detailWindow.endDate].sort()[0]
      const entries = sessions.filter(
        (s) => s.scheduledDate >= startDate && s.scheduledDate <= endDate,
      )
      return {
        startDate,
        endDate,
        workoutIds: entries.map((s) => s.workoutId),
        sessions: entries.length,
        durationSeconds: entries.reduce((sum, s) => sum + s.estimate.durationSeconds.min, 0),
        distanceMeters: entries.reduce((sum, s) => sum + s.estimate.distanceMeters.min, 0),
        durationIncomplete: entries.some((s) => s.estimate.durationSeconds.incomplete),
        distanceIncomplete: entries.some((s) => s.estimate.distanceMeters.incomplete),
        intervalSeconds: entries.reduce((sum, s) => sum + s.intervalSeconds, 0),
        intervalMeters: entries.reduce((sum, s) => sum + s.intervalMeters, 0),
      }
    },
  ).filter((week) => week.startDate <= response.detailWindow.endDate)
  return { sessions, weeks, warnings: [] as TrainingWarning[], methodVersion: LOAD_METHOD_VERSION }
}
