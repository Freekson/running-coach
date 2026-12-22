'use client'

import { useFormStatus } from 'react-dom'
import { Button } from '@/components/ui/Button'
import styles from './assessment.module.scss'

type AssessmentAction = (formData: FormData) => void | Promise<void>

function AssessmentStartFields() {
  const { pending } = useFormStatus()
  return (
    <>
      <p>Try 20 minutes at an easy pace. You can walk or stop whenever you need to.</p>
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
