'use client'

import { useState } from 'react'
import { calendarRange } from '@/lib/training-calendar'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import type { PlanPause } from '@/lib/plan-lifecycle'
import { ScheduleCalendar, type CalendarNavigation } from '.'

export type ReadOnlyScheduleWorkout = {
  workoutId: string
  scheduledDate: string
  timezone?: string
  definition: WorkoutDefinition
  cancelled?: boolean
  skipped?: boolean
  completed?: boolean
}
export function ReadOnlyTrainingCalendar({
  workouts,
  detailWindow,
  timezone,
  today,
  proposed = false,
  pauses,
  paused = false,
}: {
  workouts: ReadOnlyScheduleWorkout[]
  detailWindow: { startDate: string; endDate: string }
  timezone: string
  today: string
  proposed?: boolean
  pauses?: PlanPause[]
  paused?: boolean
}) {
  const [navigation, setNavigation] = useState<CalendarNavigation>({
    date: paused ? today : detailWindow.startDate,
    view: 'week',
  })
  const days = calendarRange(navigation.date, navigation.view).dates.map((date) => {
    const scheduled = workouts.filter((workout) => workout.scheduledDate === date)
    return {
      date,
      sessions: scheduled.map((workout) => ({
        id: workout.workoutId,
        name: workout.definition.name,
        definition: workout.definition,
        date,
        timezone: workout.timezone ?? timezone,
        status: workout.skipped
          ? ('skipped' as const)
          : workout.cancelled
            ? ('cancelled' as const)
            : workout.completed
              ? ('completed' as const)
              : proposed
                ? ('proposed' as const)
                : ('saved' as const),
      })),
      activities: [],
      rest:
        !scheduled.some((w) => !w.cancelled) &&
        date >= detailWindow.startDate &&
        date <= detailWindow.endDate,
    }
  })
  return (
    <ScheduleCalendar
      {...navigation}
      days={days}
      today={today}
      pauses={pauses}
      onNavigate={setNavigation}
    />
  )
}
