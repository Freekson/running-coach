'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Select, type SelectOption } from '@/components/ui/Select'
import styles from './assessment.module.scss'

type Effort = '' | 'easy' | 'comfortable' | 'hard'

export function AssessmentActivityForm({
  assessmentId,
  goalId,
  draftId,
  activities,
  onRecord,
}: {
  assessmentId: string
  goalId?: string
  draftId?: string
  activities: SelectOption<string>[]
  onRecord: (formData: FormData) => Promise<void>
}) {
  const [activityId, setActivityId] = useState('')
  const [effort, setEffort] = useState<Effort>('')

  return (
    <form action={onRecord} className={styles.form}>
      <input type="hidden" name="assessmentId" value={assessmentId} />
      {goalId && <input type="hidden" name="goalId" value={goalId} />}
      {draftId && <input type="hidden" name="draftId" value={draftId} />}
      <input type="hidden" name="activityId" value={activityId} />
      <input type="hidden" name="effort" value={effort} />
      <Select
        id="assessment-activity"
        label="Choose the Garmin run you completed"
        value={activityId}
        options={[{ value: '', label: 'Select a recorded run' }, ...activities]}
        onChange={setActivityId}
      />
      <Select
        id="assessment-effort"
        label="How did it feel? (optional)"
        value={effort}
        options={[
          { value: '', label: 'Not provided' },
          { value: 'easy', label: 'Easy' },
          { value: 'comfortable', label: 'Comfortable' },
          { value: 'hard', label: 'Hard' },
        ]}
        onChange={setEffort}
      />
      <Button type="submit" disabled={!activityId}>
        Record selected activity
      </Button>
    </form>
  )
}
