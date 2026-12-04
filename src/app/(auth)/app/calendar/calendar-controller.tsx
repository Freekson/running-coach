'use client'

import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import type { TrainingCalendarData } from '@/lib/training-calendar'
import { rescheduleWorkoutAction } from './actions'
import { TrainingCalendar } from './training-calendar'
import { useActivityTimezone } from '../training/use-activity-timezone'
import { LoadingState } from '@/components/ui/States'

export function CalendarController({ data }: { data: TrainingCalendarData }) {
  const router = useRouter()
  const [refreshing, startTransition] = useTransition()
  const local = useActivityTimezone(data.timezone, data.preferredTimezone)
  if (!local.ready) return <LoadingState label="Loading your training calendar…" />
  return (
    <TrainingCalendar
      data={data}
      refreshing={refreshing}
      onReload={() => startTransition(() => router.refresh())}
      onReschedule={async (input) => {
        const result = await rescheduleWorkoutAction(input)
        if (result.success) startTransition(() => router.refresh())
        return result
      }}
    />
  )
}
