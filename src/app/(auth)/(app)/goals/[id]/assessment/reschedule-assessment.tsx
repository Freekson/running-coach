'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DateField } from '@/components/ui/DateField'
import { rescheduleAssessmentAction } from './actions'

export function RescheduleAssessment({
  assessmentId,
  goalId,
  scheduledDate,
  today,
}: {
  assessmentId: string
  goalId: string
  scheduledDate: string
  today: string
}) {
  const [date, setDate] = useState(scheduledDate < today ? today : scheduledDate)
  return (
    <details>
      <summary>Reschedule assessment</summary>
      <form action={rescheduleAssessmentAction}>
        <input type="hidden" name="assessmentId" value={assessmentId} />
        <input type="hidden" name="goalId" value={goalId} />
        <input type="hidden" name="scheduledDate" value={date} />
        <DateField
          id="assessment-date"
          label="New assessment date"
          min={today}
          value={date}
          onChange={setDate}
        />
        <p>Review publication separately if this workout was sent to Intervals.icu.</p>
        <Button type="submit">Save date</Button>
      </form>
    </details>
  )
}
