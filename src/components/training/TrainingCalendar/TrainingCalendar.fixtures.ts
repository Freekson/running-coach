import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import type { ReadOnlyScheduleWorkout } from './read-only-calendar'

export const calendarDefinition: WorkoutDefinition = {
  schemaVersion: 1,
  name: 'Progression intervals',
  sport: 'RUNNING',
  steps: [
    {
      type: 'step',
      name: 'Warm up',
      termination: { type: 'time', durationSeconds: 600 },
      target: { type: 'free' },
    },
    {
      type: 'repeat',
      count: 4,
      steps: [
        {
          type: 'step',
          name: 'Work',
          termination: { type: 'distance', distanceMeters: 1000 },
          target: { type: 'pace', minSecondsPerKm: 300, maxSecondsPerKm: 330 },
        },
        {
          type: 'step',
          name: 'Recovery',
          termination: { type: 'time', durationSeconds: 90 },
          target: { type: 'free' },
        },
      ],
    },
  ],
}
export const calendarWorkouts: ReadOnlyScheduleWorkout[] = [
  { workoutId: 'intervals', scheduledDate: '2026-12-31', definition: calendarDefinition },
  {
    workoutId: 'recovery',
    scheduledDate: '2026-12-31',
    definition: { ...calendarDefinition, name: 'Evening recovery' },
  },
  {
    workoutId: 'long-run',
    scheduledDate: '2027-01-02',
    definition: {
      ...calendarDefinition,
      name: 'Long easy run with a comfortably conversational effort',
    },
  },
]
export const calendarWindow = { startDate: '2026-12-28', endDate: '2027-01-24' }
