'use client'

import { useState } from 'react'
import { useFormStatus } from 'react-dom'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import styles from './assessment.module.scss'

type AssessmentAction = (formData: FormData) => void | Promise<void>

function AssessmentStartFields() {
  const { pending } = useFormStatus()
  const [continuousRunning, setContinuousRunning] = useState<'yes' | 'no' | 'unsure'>('unsure')
  const [maxSessionMinutes, setMaxSessionMinutes] = useState<'5' | '10' | '15' | '20'>('20')

  return (
    <>
      <p>Choose what feels manageable today. You can walk or stop whenever you need to.</p>
      <div className={styles.fields}>
        <Select
          id="continuous-running"
          label="Can you currently run continuously for about 20 minutes?"
          value={continuousRunning}
          onChange={setContinuousRunning}
          disabled={pending}
          options={[
            { value: 'unsure', label: 'Not sure' },
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
          ]}
        />
        <input type="hidden" name="continuousRunning" value={continuousRunning} />
        <Select
          id="assessment-time-cap"
          label="Maximum time for this session"
          value={maxSessionMinutes}
          onChange={setMaxSessionMinutes}
          disabled={pending}
          options={[
            { value: '5', label: '5 minutes' },
            { value: '10', label: '10 minutes' },
            { value: '15', label: '15 minutes' },
            { value: '20', label: '20 minutes' },
          ]}
        />
        <input type="hidden" name="maxSessionMinutes" value={maxSessionMinutes} />
      </div>
      <div className={styles.actions}>
        <Button type="submit" loading={pending} disabled={pending}>
          Start with assessment
        </Button>
      </div>
    </>
  )
}

export function AssessmentStart({
  goalId,
  draftId,
  onStart,
}: {
  goalId: string
  draftId?: string
  onStart: AssessmentAction
}) {
  return (
    <form action={onStart} className={styles.startForm}>
      <input type="hidden" name="goalId" value={goalId} />
      {draftId && <input type="hidden" name="draftId" value={draftId} />}
      <AssessmentStartFields />
    </form>
  )
}

export function AssessmentSettings({
  goalId,
  assessmentId,
  draftId,
  expectedUpdatedAt,
  continuousRunning: initialRunning,
  maxSessionMinutes: initialMinutes,
  datePassed = false,
  onSave,
}: {
  goalId: string
  assessmentId: string
  draftId?: string
  expectedUpdatedAt: string
  continuousRunning: string | null
  maxSessionMinutes: number
  datePassed?: boolean
  onSave: AssessmentAction
}) {
  const [continuousRunning, setContinuousRunning] = useState<'yes' | 'no' | 'unsure'>(
    initialRunning === 'yes' || initialRunning === 'no' ? initialRunning : 'unsure',
  )
  const [maxSessionMinutes, setMaxSessionMinutes] = useState(
    String(Math.min(20, Math.max(5, initialMinutes))),
  )
  const minuteOptions = [...new Set([5, 10, 15, 20, Number(maxSessionMinutes)])]
    .sort((a, b) => a - b)
    .map((minutes) => ({ value: String(minutes), label: `${minutes} minutes` }))
  return (
    <details className={styles.settings}>
      <summary>Adjust assessment</summary>
      {datePassed ? (
        <p role="status">Save a new assessment date before adjusting the session.</p>
      ) : (
        <form action={onSave} className={styles.startForm}>
          <input type="hidden" name="goalId" value={goalId} />
          <input type="hidden" name="assessmentId" value={assessmentId} />
          <input type="hidden" name="expectedUpdatedAt" value={expectedUpdatedAt} />
          {draftId && <input type="hidden" name="draftId" value={draftId} />}
          <div className={styles.fields}>
            <Select
              id="adjust-continuous-running"
              label="Can you currently run continuously for about 20 minutes?"
              value={continuousRunning}
              onChange={setContinuousRunning}
              options={[
                { value: 'unsure', label: 'Not sure' },
                { value: 'yes', label: 'Yes' },
                { value: 'no', label: 'No' },
              ]}
            />
            <input type="hidden" name="continuousRunning" value={continuousRunning} />
            <Select
              id="adjust-assessment-time"
              label="Maximum time for this session"
              value={maxSessionMinutes}
              onChange={setMaxSessionMinutes}
              options={minuteOptions}
            />
            <input type="hidden" name="maxSessionMinutes" value={maxSessionMinutes} />
          </div>
          <AssessmentSaveButton />
        </form>
      )}
    </details>
  )
}

function AssessmentSaveButton() {
  const { pending } = useFormStatus()
  return (
    <Button type="submit" loading={pending} disabled={pending}>
      Save assessment
    </Button>
  )
}
