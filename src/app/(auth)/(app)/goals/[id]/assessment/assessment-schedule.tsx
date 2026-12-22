'use client'

import { createContext, useContext, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { prepareAssessmentPublicationAction } from './actions'

type ScheduleContext = {
  date: string
  savedDate: string
  today: string
  preparing: boolean
  setDate: (date: string) => void
  saveDate: () => Promise<{ success: true } | { success: false; error: string }>
  preparePublication: (input: {
    recoveryOnly: boolean
  }) => Promise<{ success: true } | { success: false; error: string }>
}

const AssessmentScheduleContext = createContext<ScheduleContext | null>(null)

export function AssessmentScheduleProvider({
  assessmentId,
  goalId,
  scheduledDate,
  today: initialToday,
  children,
}: {
  assessmentId: string
  goalId: string | null
  scheduledDate: string
  today: string
  children: ReactNode
}) {
  const [savedDate, setSavedDate] = useState(scheduledDate)
  const [today, setToday] = useState(initialToday)
  const [date, setDate] = useState(scheduledDate)
  const [preparing, setPreparing] = useState(false)
  const busy = useRef(false)
  const router = useRouter()

  async function saveDate() {
    if (busy.current) return { success: false as const, error: 'Date update in progress.' }
    busy.current = true
    setPreparing(true)
    try {
      const result = await prepareAssessmentPublicationAction({
        assessmentId,
        goalId,
        selectedDate: date,
        expectedDate: savedDate,
      })
      if (!result.success) return result
      setSavedDate(result.value.scheduledDate)
      setDate(result.value.scheduledDate)
      setToday(result.value.today)
      if (result.value.assessmentId && result.value.assessmentId !== assessmentId)
        router.replace(`/training/assessment/${result.value.assessmentId}`)
      else router.refresh()
      return { success: true as const }
    } catch {
      return { success: false as const, error: 'Could not update the date. Please try again.' }
    } finally {
      busy.current = false
      setPreparing(false)
    }
  }

  async function preparePublication({ recoveryOnly }: { recoveryOnly: boolean }) {
    if (date !== savedDate && !recoveryOnly)
      return { success: false as const, error: 'Save the selected date before publishing.' }
    return { success: true as const }
  }

  return (
    <AssessmentScheduleContext.Provider
      value={{ date, savedDate, today, preparing, setDate, saveDate, preparePublication }}
    >
      {children}
    </AssessmentScheduleContext.Provider>
  )
}

export function useAssessmentSchedule() {
  const value = useContext(AssessmentScheduleContext)
  if (!value) throw new Error('Assessment schedule is unavailable')
  return value
}
