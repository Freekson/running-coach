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
  onAlternative,
  disabled = false,
}: {
  assessment: GoalFeasibility
  onAlternative?: (alternative: GoalFeasibility['alternatives'][number]) => void
  disabled?: boolean
}) {
  const paceSeconds = Math.round(assessment.requiredPaceSecondsPerKm ?? 0)
  return (
    <section
      aria-label="Goal feasibility"
      className={styles.feasibility}
      data-status={assessment.status}
    >
      <strong>{labels[assessment.status]}</strong>
      <p role="status">{assessment.message}</p>
      {assessment.assessmentRecommendation === 'optional_easy_session' && (
        <p>
          A short, easy assessment run–walk can help gather current evidence. It is optional and
          does not replace preparation for your goal.
        </p>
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
