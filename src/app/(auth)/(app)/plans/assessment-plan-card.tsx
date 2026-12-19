import { CalendarDays, Play } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { formatLocalDate } from '@/lib/local-date-format'
import type { PlansOverview } from '@/lib/plans-overview'
import { PlanIcon } from './plan-icon'
import styles from './plans.module.scss'

type Assessment = PlansOverview['assessments'][number]

export function AssessmentPlanCard({
  assessment,
  locale,
}: {
  assessment: Assessment
  locale: string
}) {
  const { goalId, goalName, goalType, stage, draftId } = assessment
  const draftQuery = draftId ? `&draftId=${encodeURIComponent(draftId)}` : ''
  const href =
    stage === 'ready'
      ? `/training/plan/new?goalId=${encodeURIComponent(goalId)}${draftQuery}`
      : `/goals/${encodeURIComponent(goalId)}/assessment${draftId ? `?draftId=${encodeURIComponent(draftId)}` : ''}`
  const status = {
    scheduled: assessment.datePassed ? 'Assessment missed' : 'Assessment scheduled',
    record: 'Record assessment',
    needs_attention: 'Assessment needs attention',
    ready: 'Ready to create plan',
  }[stage]
  const description = {
    scheduled: assessment.datePassed
      ? 'The assessment was not recorded.'
      : 'Complete this easy run to help shape your training plan.',
    record: 'A Garmin run is available. Review and record your assessment.',
    needs_attention: 'Review the assessment and choose a usable recorded run.',
    ready: 'Your assessment is recorded and ready to use in your plan.',
  }[stage]
  return (
    <Card as="article" className={styles.planCard}>
      <header className={styles.cardHeader}>
        <PlanIcon type={goalType} />
        <div className={styles.identityText}>
          <h3>{goalName}</h3>
          <Badge
            tone={stage === 'ready' ? 'success' : stage === 'needs_attention' ? 'warning' : 'info'}
          >
            {status}
          </Badge>
        </div>
      </header>
      <dl className={styles.facts}>
        <div>
          <dt>
            <CalendarDays size={18} strokeWidth={2} aria-hidden="true" />
            <span className={styles.srOnly}>Assessment date</span>
          </dt>
          <dd>
            Assessment:{' '}
            <time dateTime={assessment.scheduledDate}>
              {formatLocalDate(assessment.scheduledDate, locale)}
            </time>
          </dd>
        </div>
      </dl>
      <p className={styles.publication}>{description}</p>
      <footer className={styles.planFooter}>
        <ButtonLink href={href} className={styles.primaryAction}>
          <Play size={18} strokeWidth={2} aria-hidden="true" />
          {stage === 'ready'
            ? 'Create training plan'
            : stage === 'record'
              ? 'Record assessment'
              : stage === 'needs_attention'
                ? 'Review assessment'
                : 'Continue assessment'}
        </ButtonLink>
      </footer>
    </Card>
  )
}
