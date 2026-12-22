'use client'

import { Button } from '@/components/ui/Button'
import type { GoalFeasibility } from '@/lib/goal-feasibility'
import styles from './goals.module.scss'

const labels = {
  allowed: 'Target assessment',
  caution: 'Consider your preparation',
  blocked: 'Adjust this target',
  insufficient_evidence: 'Assessment limited',
}

export function GoalFeasibilityFeedback({
  assessment,
  assessmentRecorded = false,
  recentActivity = false,
  onAlternative,
  disabled = false,
}: {
  assessment: GoalFeasibility
  assessmentRecorded?: boolean
  recentActivity?: boolean
  onAlternative?: (alternative: GoalFeasibility['alternatives'][number]) => void
  disabled?: boolean
}) {
  const paceSeconds = Math.round(assessment.requiredPaceSecondsPerKm ?? 0)
  const recordedWithLimitedHistory =
    assessmentRecorded && assessment.status === 'insufficient_evidence'
  const recentWithLimitedHistory =
    recentActivity && !assessmentRecorded && assessment.status === 'insufficient_evidence'
  if (
    recentWithLimitedHistory &&
    assessment.requiredPaceSecondsPerKm === null &&
    (!onAlternative || assessment.alternatives.length === 0)
  )
    return null
  return (
    <section
      aria-label="Goal feasibility"
      className={styles.feasibility}
      data-status={assessment.status}
    >
      {!recentWithLimitedHistory && (
        <>
          <strong>
            {recordedWithLimitedHistory ? 'Assessment recorded' : labels[assessment.status]}
          </strong>
          <p role="status">
            {recordedWithLimitedHistory
              ? 'Your assessment run is recorded. Your recent running history is still limited.'
              : assessment.message}
          </p>
        </>
      )}
      {!assessmentRecorded && assessment.assessmentRecommendation === 'optional_easy_session' && (
        <p>A short, easy assessment gathers current evidence to guide training.</p>
      )}
      {assessment.requiredPaceSecondsPerKm !== null && (
        <p>
          Required pace: {Math.floor(paceSeconds / 60)}:{String(paceSeconds % 60).padStart(2, '0')}{' '}
          /km.
        </p>
      )}
      {onAlternative && assessment.alternatives.length > 0 && (
        <div className={styles.actions}>
          {assessment.alternatives.map((alternative) => (
            <Button
              key={alternative.kind}
              variant="secondary"
              disabled={disabled}
              onClick={() => onAlternative(alternative)}
            >
              {alternative.label}
            </Button>
          ))}
        </div>
      )}
    </section>
  )
}
