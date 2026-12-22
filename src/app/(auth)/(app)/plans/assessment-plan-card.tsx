import { CalendarDays, Clock3, Play, Trash2, Upload } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { formatLocalDate } from '@/lib/local-date-format'
import { formatDuration } from '@/lib/workout-estimate'
import type { PlansOverview } from '@/lib/plans-overview'
import { PlanIcon } from './plan-icon'
import styles from './plans.module.scss'

type Assessment = PlansOverview['assessments'][number]

export function AssessmentPlanCard({
  assessment,
  locale,
  onDelete,
  pending = false,
  featured = false,
}: {
  assessment: Assessment
  locale: string
  onDelete?: () => void
  pending?: boolean
  featured?: boolean
}) {
  const { goalId, goalName, goalType, stage, draftId } = assessment
  const draftQuery = draftId ? `&draftId=${encodeURIComponent(draftId)}` : ''
  const href =
    stage === 'ready'
      ? goalId
        ? `/training/plan/new?goalId=${encodeURIComponent(goalId)}${draftQuery}`
        : `/training/plan/new?purpose=RUNNING_FITNESS${draftQuery}`
      : `/training/assessment/${encodeURIComponent(assessment.assessmentId)}${draftId ? `?draftId=${encodeURIComponent(draftId)}` : ''}`
  const status = {
    scheduled: assessment.datePassed ? 'Assessment missed' : 'Assessment scheduled',
    record: 'Record assessment',
    needs_attention: 'Assessment needs attention',
    ready: 'Ready to create plan',
    deleting: 'Deletion needs attention',
  }[stage]
  const description = {
    scheduled: assessment.datePassed
      ? 'The assessment was not recorded.'
      : 'Complete this easy run to help shape your training plan.',
    record: 'A Garmin run is available. Review and record your assessment.',
    needs_attention: 'Review the assessment and choose a usable recorded run.',
    ready: 'Your assessment is recorded and ready to use in your plan.',
    deleting: 'Retry deleting this plan to remove its workout from Intervals.icu.',
  }[stage]
  const nextStep = {
    scheduled:
      assessment.publication === 'published'
        ? 'Complete the scheduled run, then sync Garmin and record your activity.'
        : 'Review the assessment and publish the workout, then sync your completed run.',
    record: 'Choose the run you completed and record it as your assessment.',
    needs_attention: 'Review the available activity or sync Garmin again.',
    ready: 'Continue setting up your training plan.',
    deleting: 'Retry deleting the plan to remove the workout from Intervals.icu.',
  }[stage]
  const publication = {
    not_published: 'Not published',
    published: 'Sent to Intervals.icu',
    pending: 'Publication pending',
    attention: 'Publication needs attention',
  }[assessment.publication]
  const duration = assessment.durationSeconds
    ? assessment.durationSeconds % 60 === 0
      ? `${assessment.durationSeconds / 60} min`
      : formatDuration(assessment.durationSeconds)
    : null
  return (
    <Card as="article" className={`${styles.planCard} ${featured ? styles.featuredPlan : ''}`}>
      <header className={styles.cardHeader}>
        <PlanIcon type={goalType} />
        <div className={styles.identityText}>
          <h3>{goalName}</h3>
          <Badge
            tone={
              stage === 'ready'
                ? 'success'
                : stage === 'needs_attention' || stage === 'deleting'
                  ? 'warning'
                  : 'info'
            }
          >
            {status}
          </Badge>
        </div>
      </header>
      <div className={featured ? styles.featuredBody : undefined}>
        <div className={styles.featuredDetails}>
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
            {duration && (
              <div>
                <dt>
                  <Clock3 size={18} strokeWidth={2} aria-hidden="true" />
                  <span className={styles.srOnly}>Workout duration</span>
                </dt>
                <dd>Workout: {duration}</dd>
              </div>
            )}
            <div>
              <dt>
                <Upload size={18} strokeWidth={2} aria-hidden="true" />
                <span className={styles.srOnly}>Publication</span>
              </dt>
              <dd>{publication}</dd>
            </div>
          </dl>
          <p className={styles.publication}>{description}</p>
        </div>
        {featured && (
          <section className={styles.nextPanel} aria-label="Next step">
            <p className={styles.panelLabel}>Next step</p>
            <h4>
              {stage === 'ready'
                ? 'Create your plan'
                : stage === 'deleting'
                  ? 'Finish deleting the plan'
                  : 'Easy running assessment'}
            </h4>
            <p>{nextStep}</p>
          </section>
        )}
      </div>
      <footer className={styles.planFooter}>
        {stage !== 'deleting' && (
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
        )}
        {onDelete &&
          (stage === 'deleting' ? (
            <Button variant="secondary" disabled={pending} onClick={onDelete}>
              Retry deletion
            </Button>
          ) : (
            <Button
              variant="secondary"
              className={`${styles.iconAction} ${styles.dangerAction}`}
              aria-label={`Delete plan for ${goalName}`}
              title="Delete plan"
              disabled={pending}
              onClick={onDelete}
            >
              <Trash2 size={18} strokeWidth={2} aria-hidden="true" />
            </Button>
          ))}
      </footer>
    </Card>
  )
}
