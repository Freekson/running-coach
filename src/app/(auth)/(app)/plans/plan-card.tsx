import { InlineSkeleton } from '@/components/ui/Skeleton'
import Link from 'next/link'
import {
  CalendarDays,
  CalendarClock,
  CheckCheck,
  CircleX,
  History,
  Layers,
  Pencil,
  Play,
  Target,
} from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { useAthleteTimezone } from '@/lib/use-athlete-timezone'
import { formatLocalDateTime } from '@/lib/local-time'
import { formatLocalDate } from '@/lib/local-date-format'
import type { PlansOverview } from '@/lib/plans-overview'
import { PlanIcon } from './plan-icon'
import styles from './plans.module.scss'
export function PlanCard({
  plan,
  locale,
  pending,
  onCancel,
  onCleanup,
}: {
  plan: PlansOverview['plans'][number]
  locale: string
  pending: boolean
  onCancel?: () => void
  onCleanup?: () => void
}) {
  const timezone = useAthleteTimezone()
  const active = plan.status === 'ACTIVE'
  const showCleanup =
    !active &&
    (plan.status === 'CANCELED' || plan.publication !== 'unsent' || plan.cleanup !== 'kept')
  const date = (value: string) => formatLocalDate(value, locale)
  const label = active ? 'Active' : plan.status === 'COMPLETED' ? 'Completed' : 'Canceled'
  return (
    <Card as="article" className={styles.planCard}>
      <header className={styles.cardHeader}>
        <PlanIcon type={plan.goalType} />
        <div className={styles.identityText}>
          <h3>{plan.goalName}</h3>
          {!active && <Badge>{label}</Badge>}
        </div>
      </header>
      <dl className={styles.facts}>
        <div>
          <dt>
            <Target size={18} strokeWidth={2} aria-hidden="true" />
            <span className={styles.srOnly}>Goal</span>
          </dt>
          <dd>
            Goal:{' '}
            <Link
              aria-label={`Goal: ${plan.goalName}`}
              href={plan.archived ? '/goals' : `/goals/${plan.goalId}/edit`}
            >
              {plan.goalName}
            </Link>
            {plan.archived && ' (archived)'}
          </dd>
        </div>
        {plan.revisionNumber && (
          <div>
            <dt>
              <Layers size={18} strokeWidth={2} aria-hidden="true" />
              <span className={styles.srOnly}>Version</span>
            </dt>
            <dd>Latest version: {plan.revisionNumber}</dd>
          </div>
        )}
        {plan.detailWindow && (
          <div>
            <dt>
              <CalendarDays size={18} strokeWidth={2} aria-hidden="true" />
              <span className={styles.srOnly}>Detailed period</span>
            </dt>
            <dd>
              {date(plan.detailWindow.startDate)} {'\u2013'} {date(plan.detailWindow.endDate)}
            </dd>
          </div>
        )}
        {active && plan.nextSession && (
          <div>
            <dt>
              <CalendarClock size={18} strokeWidth={2} aria-hidden="true" />
              <span className={styles.srOnly}>Next session</span>
            </dt>
            <dd>
              Next: {plan.nextSession.name}
              <span className={styles.nextDate}>{date(plan.nextSession.date)}</span>
            </dd>
          </div>
        )}
        {plan.endedAt && (
          <div>
            <dt>
              <CheckCheck size={18} strokeWidth={2} aria-hidden="true" />
              <span className={styles.srOnly}>Ended</span>
            </dt>
            <dd>
              {label}{' '}
              <time dateTime={plan.endedAt}>
                {timezone ? formatLocalDateTime(plan.endedAt, timezone) : <InlineSkeleton />}
              </time>
            </dd>
          </div>
        )}
      </dl>
      {active ? (
        <p className={styles.publication}>
          {plan.publication === 'sent'
            ? 'Sent to Intervals.icu; watch delivery unverified'
            : plan.publication === 'attention'
              ? 'Intervals.icu publication needs review'
              : plan.publication === 'partial'
                ? 'Some sessions are pending or sent to Intervals.icu'
                : 'Not sent to Intervals.icu'}
        </p>
      ) : (
        <div className={styles.pastNotes}>
          <p>
            {plan.status === 'COMPLETED'
              ? plan.goalType === 'CONSISTENCY'
                ? 'The consistency period has ended. Goal achievement is tracked separately.'
                : 'Goal achieved from recorded activities.'
              : 'Recorded activities and saved versions are preserved.'}
          </p>
          {showCleanup && (
            <p>
              {plan.cleanup === 'finished'
                ? 'Future workout cleanup is complete in Intervals.icu. Check your watch separately.'
                : plan.cleanup === 'pending'
                  ? 'Remote cleanup needs attention. Connect Intervals.icu and retry; previously sent workouts may still be present.'
                  : 'Published workouts were kept in Intervals.icu.'}
            </p>
          )}
        </div>
      )}
      <footer className={styles.planFooter}>
        {plan.revisionNumber && (
          <ButtonLink className={styles.primaryAction} href={`/training/plan/${plan.id}`}>
            <Play size={18} strokeWidth={2} aria-hidden="true" />
            View plan
          </ButtonLink>
        )}
        <div className={styles.iconActions}>
          {active && !plan.archived && (
            <ButtonLink
              href={`/training/plan/refresh?planId=${plan.id}`}
              variant="secondary"
              className={styles.iconAction}
              aria-label={`Update plan for ${plan.goalName}`}
              title="Update plan"
              disabled={pending}
            >
              <Pencil size={18} strokeWidth={2} aria-hidden="true" />
            </ButtonLink>
          )}
          {plan.revisionNumber && (
            <ButtonLink
              href={`/training/plan/${plan.id}#plan-history`}
              variant="secondary"
              className={styles.iconAction}
              aria-label={`Plan history for ${plan.goalName}`}
              title="Plan history"
            >
              <History size={18} strokeWidth={2} aria-hidden="true" />
            </ButtonLink>
          )}
          {active && onCancel && plan.revisionId && (
            <Button
              variant="secondary"
              className={`${styles.iconAction} ${styles.dangerAction}`}
              aria-label={`Cancel plan for ${plan.goalName}`}
              title="Cancel plan"
              disabled={pending}
              onClick={onCancel}
            >
              <CircleX size={18} strokeWidth={2} aria-hidden="true" />
            </Button>
          )}
        </div>
      </footer>
      {showCleanup && onCleanup && plan.revisionId && plan.cleanup !== 'finished' && (
        <Button variant="secondary" disabled={pending} onClick={onCleanup}>
          {plan.cleanup === 'pending'
            ? 'Retry remote cleanup'
            : 'Remove future workouts from Intervals.icu'}
        </Button>
      )}
    </Card>
  )
}
