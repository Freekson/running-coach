'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { calendarRange, type TrainingCalendarData } from '@/lib/training-calendar'
import { rescheduleWorkoutAction, skipWorkoutAction } from './actions'
import { TrainingCalendar } from './training-calendar'
import { useActivityTimezone } from '../training/use-activity-timezone'
import { CalendarLoading } from './calendar-loading'

export function CalendarController({ data }: { data: TrainingCalendarData }) {
  const router = useRouter()
  const [refreshing, startTransition] = useTransition()
  const [navigation, setNavigation] = useState({ date: data.date, view: data.view })
  const local = useActivityTimezone(data.timezone, data.preferredTimezone)
  if (!local.ready)
    return (
      <CalendarLoading
        view={data.view}
        dayCount={calendarRange(data.date, data.view).dates.length}
      />
    )
  return (
    <TrainingCalendar
      data={refreshing ? { ...data, ...navigation } : data}
      onNavigate={({ date, view }) => {
        setNavigation({ date, view })
        startTransition(() => router.push(`/app/calendar?date=${date}&view=${view}`))
      }}
      refreshing={refreshing}
      onReload={() => startTransition(() => router.refresh())}
      onReschedule={async (input) => {
        const result = await rescheduleWorkoutAction(input)
        if (result.success) startTransition(() => router.refresh())
        return result
      }}
      onSkip={async (input) => {
        const result = await skipWorkoutAction(input)
        if (result.success) startTransition(() => router.refresh())
        return result
      }}
    />
  )
}
