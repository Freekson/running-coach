'use client'

import { useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { DateField } from '@/components/ui/DateField'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { useAssessmentSchedule } from './assessment-schedule'
import styles from './assessment.module.scss'

export function RescheduleAssessment({
  assessmentId,
  goalId,
}: {
  assessmentId: string
  goalId: string | null
}) {
  const { date, savedDate, today, setDate, preparing, saveDate } = useAssessmentSchedule()
  const [feedback, setFeedback] = useState<{ error: boolean; message: string }>()
  const past = savedDate < today
  return (
    <section className={styles.schedule} aria-labelledby="assessment-date-heading">
      <div className={styles.row}>
        <div className={styles.scheduleTitle}>
          <SectionHeading
            id="assessment-date-heading"
            icon={CalendarDays}
            iconVariant="plain"
            title="Assessment date"
            subtitle="The day you plan to complete the assessment."
            className={styles.rowHeading}
          />
          {past && <p role="status">Missed</p>}
          {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
        </div>
        <form
          action={async () => {
            setFeedback(undefined)
            const result = await saveDate()
            setFeedback(
              result.success
                ? { error: false, message: 'Assessment date saved.' }
                : { error: true, message: result.error },
            )
          }}
          className={date !== savedDate ? styles.dateFormChanged : undefined}
        >
          <input type="hidden" name="assessmentId" value={assessmentId} />
          {goalId && <input type="hidden" name="goalId" value={goalId} />}
          <input type="hidden" name="scheduledDate" value={date} />
          <div className={styles.dateField}>
            <DateField
              id="assessment-date"
              label="Assessment date"
              min={today}
              value={date}
              onChange={(next) => {
                setFeedback(undefined)
                setDate(next)
              }}
              disabled={preparing}
            />
          </div>
          {date !== savedDate && (
            <Button type="submit" loading={preparing}>
              Save date
            </Button>
          )}
        </form>
      </div>
    </section>
  )
}
