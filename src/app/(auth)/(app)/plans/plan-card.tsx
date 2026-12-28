import { InlineSkeleton } from '@/components/ui/Skeleton'
import Link from 'next/link'
import { useId, useState } from 'react'
import { CalendarDays, CheckCheck, Target } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { useAthleteTimezone } from '@/lib/use-athlete-timezone'
import { formatLocalDateTime } from '@/lib/local-time'
import { formatLocalDate } from '@/lib/local-date-format'
import type { PlansOverview } from '@/lib/plans-overview'
import type { GarminSyncState } from '@/lib/garmin-sync-state'
import { estimateWorkout, formatEstimate } from '@/lib/workout-estimate'
import {
  RevisionPublication,
  PublicationStatusBadge,
  overviewPublicationStatus,
  type PublicationActions,
} from '../training/plan/revision-publication'
import type { PlanPublicationStatus } from '@/lib/plan-publication'
import { SessionDetailsDialog } from '@/components/training/TrainingCalendar'
import { ActivitySyncPanel } from '../training/activity-sync-panel'
import { PlanIcon } from './plan-icon'
import { PlanActionsMenu } from './plan-actions-menu'
import styles from './plans.module.scss'
export function PlanCard({
  plan,
  locale,
  pending,
  onCancel,
  onPause,
  onCleanup,
  featured = false,
  trainingSync,
  publicationActions,
  publicationDisconnected,
  onPublicationChanged,
}: {
  plan: PlansOverview['plans'][number]
  locale: string
  pending: boolean
  onCancel?: () => void
  onPause?: () => void
  onCleanup?: () => void
  featured?: boolean
  trainingSync?: GarminSyncState
  publicationActions?: PublicationActions
  publicationDisconnected?: boolean
  onPublicationChanged?: () => void
}) {
  const timezone = useAthleteTimezone()
  const nextMetadataId = useId()
  const [openWorkoutId, setOpenWorkoutId] = useState<string | null>(null)
  const [publicationStatus, setPublicationStatus] = useState<PlanPublicationStatus>()
  const active = plan.status === 'ACTIVE'
  const paused = plan.status === 'PAUSED'
  const current = active || paused
  const planName = plan.name ?? plan.goalName
  const planHref = `/training/plan/${plan.id}`
  const nextSession = active ? plan.nextSession : null
  const duration = nextSession && estimateWorkout(nextSession.definition).durationSeconds
  const canPublish =
    active &&
    !plan.archived &&
    !!plan.revisionId &&
    !!publicationActions &&
    plan.hasPublicationChanges !== false
  const showCleanup =
    !active &&
    (plan.status === 'CANCELED' || plan.publication !== 'unsent' || plan.cleanup !== 'kept')
  const date = (value: string) => formatLocalDate(value, locale)
  const label = paused ? 'Paused' : plan.status === 'COMPLETED' ? 'Completed' : 'Canceled'
  const schedule = plan.detailWindow && (
    <>
      <time dateTime={plan.detailWindow.startDate}>{date(plan.detailWindow.startDate)}</time>
      {' \u2013 '}
      <time dateTime={plan.detailWindow.endDate}>{date(plan.detailWindow.endDate)}</time>
    </>
  )
  return (
    <Card
      as="article"
      className={`${styles.planCard} ${current ? styles.currentPlan : featured ? styles.featuredPlan : ''}`}
    >
      <div className={current ? styles.currentPlanHeader : undefined}>
        <div className={styles.featuredDetails}>
          <header className={styles.cardHeader}>
            <PlanIcon type={plan.goalType} />
            <div className={styles.identityText}>
              <div className={styles.planTitleRow}>
                <h3>
                  {plan.revisionId ? (
                    <Link className={styles.planTitle} href={planHref}>
                      {planName}
                    </Link>
                  ) : (
                    planName
                  )}
                </h3>
              </div>
              <div className={styles.planMetadata}>
                {active && schedule && <span>{schedule}</span>}
                {active ? (
                  <PublicationStatusBadge
                    status={
                      (canPublish ? publicationStatus : undefined) ??
                      plan.publicationStatus ??
                      overviewPublicationStatus(plan.publication)
                    }
                  />
                ) : (
                  <Badge>{label}</Badge>
                )}
              </div>
            </div>
          </header>
          {(plan.goalId || (!current && (schedule || plan.endedAt))) && (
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
              {schedule && !current && (
                <div>
                  <dt>
                    <CalendarDays size={18} strokeWidth={2} aria-hidden="true" />
                    <span className={styles.srOnly}>Detailed period</span>
                  </dt>
                  <dd>
                    <span className={styles.factLabel}>Workout schedule</span>
                    {schedule}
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
          )}
          {!active && !paused ? (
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
          {paused && plan.cleanup === 'pending' && (
            <p role="status">Workout removal from Intervals.icu still needs attention.</p>
          )}
        </div>
        {current && (
          <div className={styles.currentPlanActions}>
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
            {trainingSync && (
              <ActivitySyncPanel initial={trainingSync} compact syncLabel="Sync workouts" />
            )}
            {paused && !plan.archived && (
              <ButtonLink href={`/training/plan/refresh?planId=${plan.id}`} disabled={pending}>
                Resume plan
              </ButtonLink>
            )}
            <PlanActionsMenu
              name={planName}
              updateHref={
                active && !plan.archived ? `/training/plan/refresh?planId=${plan.id}` : undefined
              }
              onPause={active && plan.revisionId ? onPause : undefined}
              onFinish={plan.revisionId ? onCancel : undefined}
              disabled={pending}
            />
          </div>
        )}
      </div>
      {active && (
        <section className={styles.currentSchedule} aria-label="Next workout">
          {nextSession ? (
            <button
              type="button"
              className={styles.nextWorkoutButton}
              aria-label={`View ${nextSession.name} details`}
              aria-describedby={nextMetadataId}
              aria-haspopup="dialog"
              onClick={() => setOpenWorkoutId(nextSession.id)}
            >
              <span className={styles.nextWorkoutCopy}>
                <span className={styles.nextWorkoutLabel}>Next workout</span>
                <strong>{nextSession.name}</strong>
              </span>
              <span id={nextMetadataId} className={styles.nextWorkoutMeta}>
                <time dateTime={nextSession.date}>{date(nextSession.date)}</time>
                {duration && !duration.incomplete && duration.max > 0 && (
                  <span>
                    <span className={styles.srOnly}>Duration </span>
                    {formatEstimate(duration, 'time')}
                  </span>
                )}
              </span>
            </button>
          ) : (
            <p className={styles.emptySchedule}>
              No upcoming workout is available in this schedule.
            </p>
          )}
        </section>
      )}
      {active && plan.progress && plan.progress.total > 0 && (
        <div className={styles.progress}>
          <p>
            <strong>
              {plan.progress.completed} of {plan.progress.total}
            </strong>{' '}
            workouts completed
          </p>
          <progress
            className={styles.progressBar}
            aria-label="Workouts completed in this schedule"
            value={plan.progress.completed}
            max={plan.progress.total}
          />
        </div>
      )}
      {nextSession && openWorkoutId === nextSession.id && (
        <SessionDetailsDialog
          session={{ ...nextSession, status: 'planned' }}
          onClose={() => setOpenWorkoutId(null)}
        />
      )}
      {showCleanup && onCleanup && plan.revisionId && plan.cleanup !== 'finished' && (
        <Button variant="secondary" disabled={pending} onClick={onCleanup}>
          {plan.cleanup === 'pending'
            ? plan.status === 'CANCELED' || paused
              ? 'Retry workout removal'
              : 'Retry remote cleanup'
            : 'Remove future workouts from Intervals.icu'}
        </Button>
      )}
    </Card>
  )
}
