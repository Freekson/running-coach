import { InlineSkeleton } from '@/components/ui/Skeleton'
import Link from 'next/link'
import { useState } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  CalendarClock,
  CheckCheck,
  CircleX,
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
import {
  RevisionPublication,
  PublicationStatusBadge,
  overviewPublicationStatus,
  type PublicationActions,
  type PublicationStatus,
} from '../training/plan/revision-publication'
import { SessionDetailsDialog } from '@/components/training/TrainingCalendar'
import { PlanIcon } from './plan-icon'
import { PlanRename } from './plan-rename'
import type { LifecycleActions } from '@/lib/plan-lifecycle'
import styles from './plans.module.scss'
export function PlanCard({
  plan,
  locale,
  pending,
  onCancel,
  onCleanup,
  featured = false,
  publicationActions,
  publicationDisconnected,
  onPublicationChanged,
  onRename,
}: {
  plan: PlansOverview['plans'][number]
  locale: string
  pending: boolean
  onCancel?: () => void
  onCleanup?: () => void
  featured?: boolean
  publicationActions?: PublicationActions
  publicationDisconnected?: boolean
  onPublicationChanged?: () => void
  onRename?: LifecycleActions['onRename']
}) {
  const timezone = useAthleteTimezone()
  const [openWorkoutId, setOpenWorkoutId] = useState<string | null>(null)
  const [publicationStatus, setPublicationStatus] = useState<PublicationStatus>()
  const active = plan.status === 'ACTIVE'
  const planName = plan.name ?? plan.goalName
  const canPublish = active && !plan.archived && !!plan.revisionId && !!publicationActions
  const showCleanup =
    !active &&
    (plan.status === 'CANCELED' || plan.publication !== 'unsent' || plan.cleanup !== 'kept')
  const date = (value: string) => formatLocalDate(value, locale)
  const label = active ? 'Active' : plan.status === 'COMPLETED' ? 'Completed' : 'Canceled'
  return (
    <Card as="article" className={`${styles.planCard} ${featured ? styles.featuredPlan : ''}`}>
      <div className={featured && active ? styles.activePlanBody : undefined}>
        <div className={styles.featuredDetails}>
          <header className={styles.cardHeader}>
            <PlanIcon type={plan.goalType} />
            <div className={styles.identityText}>
              <div className={styles.planTitleRow}>
                <h3>
                  {plan.revisionId ? (
                    <Link className={styles.planTitle} href={`/training/plan/${plan.id}`}>
                      {planName}
                    </Link>
                  ) : (
                    planName
                  )}
                </h3>
                {onRename && (
                  <PlanRename
                    planId={plan.id}
                    name={plan.name ?? null}
                    fallbackName={plan.goalName}
                    onRename={onRename}
                    onChanged={onPublicationChanged}
                    disabled={pending}
                    iconOnly
                  />
                )}
              </div>
              {active ? (
                <PublicationStatusBadge
                  status={
                    (canPublish && publicationStatus) || overviewPublicationStatus(plan.publication)
                  }
                />
              ) : (
                <Badge>{label}</Badge>
              )}
            </div>
          </header>
          <dl className={styles.facts}>
            {plan.goalId && (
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
            )}
            {plan.detailWindow && (
              <div>
                <dt>
                  <CalendarDays size={18} strokeWidth={2} aria-hidden="true" />
                  <span className={styles.srOnly}>Detailed period</span>
                </dt>
                <dd>
                  <span className={styles.factLabel}>Workout schedule</span>
                  <time dateTime={plan.detailWindow.startDate}>
                    {date(plan.detailWindow.startDate)}
                  </time>
                  {' \u2013 '}
                  <time dateTime={plan.detailWindow.endDate}>
                    {date(plan.detailWindow.endDate)}
                  </time>
                </dd>
              </div>
            )}
            {active && plan.nextSession && !featured && (
              <div>
                <dt>
                  <CalendarClock size={18} strokeWidth={2} aria-hidden="true" />
                  <span className={styles.srOnly}>Next session</span>
                </dt>
                <dd>
                  Next:{' '}
                  <button
                    type="button"
                    className={styles.nextWorkoutButton}
                    aria-label={`View ${plan.nextSession.name} details`}
                    aria-haspopup="dialog"
                    onClick={() => setOpenWorkoutId(plan.nextSession?.id ?? null)}
                  >
                    <span>{plan.nextSession.name}</span>
                    <ArrowUpRight size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                  </button>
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
          {!active ? (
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
                    ? 'Future workout cleanup is complete in Intervals.icu.'
                    : plan.cleanup === 'pending'
                      ? 'Remote cleanup needs attention. Connect Intervals.icu and retry; previously sent workouts may still be present.'
                      : 'Published workouts were kept in Intervals.icu.'}
                </p>
              )}
            </div>
          ) : null}
        </div>
        {featured && active && (
          <section
            className={`${styles.nextPanel} ${styles.currentNextPanel}`}
            aria-label="Next workout"
          >
            <div className={styles.nextPanelHeader}>
              <p className={styles.panelLabel}>Next workout</p>
              {plan.nextSession && (
                <time className={styles.nextPanelDate} dateTime={plan.nextSession.date}>
                  {date(plan.nextSession.date)}
                </time>
              )}
            </div>
            {plan.nextSession ? (
              <h4>
                <button
                  type="button"
                  className={styles.nextWorkoutButton}
                  aria-label={`View ${plan.nextSession.name} details`}
                  aria-haspopup="dialog"
                  onClick={() => setOpenWorkoutId(plan.nextSession?.id ?? null)}
                >
                  <span>{plan.nextSession.name}</span>
                  <ArrowUpRight size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                </button>
              </h4>
            ) : (
              <p>No upcoming workout is available in this schedule.</p>
            )}
            {plan.progress && plan.progress.total > 0 && (
              <div className={styles.progress}>
                <div className={styles.progressHeader}>
                  <span>Workouts completed</span>
                  <span>
                    {plan.progress.completed} / {plan.progress.total}
                  </span>
                </div>
                <progress
                  className={styles.progressBar}
                  aria-label="Workouts completed in this schedule"
                  value={plan.progress.completed}
                  max={plan.progress.total}
                />
              </div>
            )}
          </section>
        )}
      </div>
      <footer className={styles.planFooter}>
        {canPublish && plan.revisionId && publicationActions && (
          <RevisionPublication
            key={`${plan.id}:${plan.revisionId}`}
            planId={plan.id}
            revisionId={plan.revisionId}
            {...publicationActions}
            fallbackStatus={plan.publication}
            disconnected={publicationDisconnected}
            onChanged={onPublicationChanged}
            showStatus={false}
            onStatusChange={setPublicationStatus}
            primaryAction
          />
        )}
        <div
          className={`${styles.footerActions} ${canPublish ? styles.footerActionsAfterPublication : ''}`}
        >
          {plan.revisionNumber && (
            <ButtonLink
              variant={canPublish ? 'secondary' : 'primary'}
              href={`/training/plan/${plan.id}`}
            >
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
                aria-label={`Update plan for ${planName}`}
                title="Update plan"
                disabled={pending}
              >
                <Pencil size={18} strokeWidth={2} aria-hidden="true" />
              </ButtonLink>
            )}
            {active && onCancel && plan.revisionId && (
              <Button
                variant="secondary"
                className={`${styles.iconAction} ${styles.dangerAction}`}
                aria-label={`Cancel plan for ${planName}`}
                title="Cancel plan"
                disabled={pending}
                onClick={onCancel}
              >
                <CircleX size={18} strokeWidth={2} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      </footer>
      {plan.nextSession && active && openWorkoutId === plan.nextSession.id && (
        <SessionDetailsDialog
          session={{ ...plan.nextSession, status: 'planned' }}
          onClose={() => setOpenWorkoutId(null)}
        />
      )}
      {showCleanup && onCleanup && plan.revisionId && plan.cleanup !== 'finished' && (
        <Button variant="secondary" disabled={pending} onClick={onCleanup}>
          {plan.cleanup === 'pending'
            ? plan.status === 'CANCELED'
              ? 'Retry cancellation'
              : 'Retry remote cleanup'
            : 'Remove future workouts from Intervals.icu'}
        </Button>
      )}
    </Card>
  )
}
