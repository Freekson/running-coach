'use client'

import { InlineSkeleton } from '@/components/ui/Skeleton'

import { BackLink } from '@/components/ui/BackLink'

import type { ReactNode } from 'react'
import { CalendarDays, Flag } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Select } from '@/components/ui/Select'
import { SectionHeading } from '@/components/ui/SectionHeading'
import {
  ReadOnlyTrainingCalendar,
  type ReadOnlyScheduleWorkout,
} from '@/components/training/TrainingCalendar/read-only-calendar'
import { formatLocalDate } from '@/lib/local-date-format'
import { useAthleteTimezone } from '@/lib/use-athlete-timezone'
import { formatLocalDateTime } from '@/lib/local-time'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { PlanContent } from '@/schemas/plan-content.v1'
import type { PlanConstraints } from '@/lib/plan-constraints'
import { RevisionSnapshot } from './revision-snapshot'
import styles from '../plan-detail.module.scss'
import review from '../new/plan-review.module.scss'
import { TrainingPhases } from '../training-phases'

export type PlanHistoryData = {
  planId: string
  currentRevisionId: string | null
  canUpdate: boolean
  outcome?: 'Completed' | 'Canceled'
  prePlanAssessment?: {
    scheduledDate: string
    result: {
      durationSeconds?: number | null
      elapsedDurationSeconds?: number | null
      movingDurationSeconds?: number | null
      distanceMeters?: number | null
      paceSecondsPerKm?: number | null
      averageHrBpm?: number | null
    } | null
    effort: string | null
    discomfort: boolean | null
    stoppedEarly: boolean | null
  }
  versions: { id: string; number: number }[]
  revision: {
    id: string
    number: number
    approvedAt: string
    goalName: string
    macroPlan: PlanContent['macroPlan']
    detailWindow: PlanContent['detailWindow']
    constraints: PlanConstraints
    workouts: ReadOnlyScheduleWorkout[]
    today: string
    downloadJson: string
    hasAssessment?: boolean
  }
}

export function PlanHistoryScreen({
  data,
  onSelectVersion,
  pending = false,
  publication,
  assessment,
  publicationHistory,
}: {
  data: PlanHistoryData
  onSelectVersion: (revisionId: string) => void
  pending?: boolean
  publication?: ReactNode
  assessment?: ReactNode
  publicationHistory?: ReactNode
}) {
  const timezone = useAthleteTimezone()
  const locale = useBrowserLocale()
  const { revision } = data
  const current = revision.id === data.currentRevisionId
  const date = (value: string) => formatLocalDate(value, locale)
  const weeks =
    'endDate' in revision.macroPlan
      ? Math.ceil(
          (Date.parse(revision.macroPlan.endDate) -
            Date.parse(revision.macroPlan.startDate) +
            86400000) /
            604800000,
        )
      : null
  const sessions = revision.workouts.filter(
    (workout) =>
      !workout.cancelled &&
      !workout.skipped &&
      workout.scheduledDate >= revision.detailWindow.startDate &&
      workout.scheduledDate <= revision.detailWindow.endDate,
  ).length
  const approval = timezone ? (
    formatLocalDateTime(revision.approvedAt, timezone, locale)
  ) : (
    <InlineSkeleton />
  )
  return (
    <main className={`${styles.screen} ${review.review}`} aria-busy={pending || undefined}>
      <div className={styles.actions}>
        <BackLink href="/plans">Back to Plans</BackLink>
      </div>
      <header>
        <h1 id="plan-history">Plan history</h1>
        <p>Browse saved versions. Viewing an earlier version keeps your current plan unchanged.</p>
      </header>
      {assessment}
      <Card as="section" className={styles.card} aria-label="Plan version selection">
        <div className={styles.heading}>
          <div className={styles.selector}>
            <Select
              id="plan-version"
              label="Plan version"
              value={revision.id}
              disabled={pending}
              options={data.versions.map((version) => ({
                value: version.id,
                label: `Version ${version.number}${version.id === data.currentRevisionId ? ' (current)' : ''}`,
              }))}
              onChange={onSelectVersion}
            />
          </div>
          {data.outcome && <Badge>{data.outcome} plan</Badge>}
          <Badge tone={current && !data.outcome ? 'success' : 'neutral'}>
            {current ? 'Current version' : 'Historical version'}
          </Badge>
        </div>
        <div className={styles.actions}>
          {current && data.canUpdate && !data.outcome && (
            <>
              <ButtonLink href={`/training/plan/refresh?planId=${data.planId}`} disabled={pending}>
                Update plan
              </ButtonLink>
              {publication}
            </>
          )}
          {!current && data.currentRevisionId && (
            <ButtonLink
              variant="secondary"
              href={`/training/plan/${data.planId}`}
              disabled={pending}
            >
              View current version
            </ButtonLink>
          )}
          <RevisionSnapshot
            revisionNumber={revision.number}
            json={revision.downloadJson}
            disabled={pending}
          />
        </div>
        {data.outcome ? (
          <p>
            This {data.outcome.toLowerCase()} plan is read-only. Saved versions and recorded
            progress are preserved. Plan completion does not mark the goal as achieved.
          </p>
        ) : (
          !current && (
            <p>
              This is a read-only saved version. Updates and publication belong to the current plan.
            </p>
          )
        )}
        {publicationHistory}
      </Card>
      <Card as="section" className={styles.card} aria-labelledby="saved-plan-summary">
        <SectionHeading
          icon={Flag}
          title={revision.goalName}
          id="saved-plan-summary"
          iconVariant="plain"
        />
        <p>
          Version {revision.number} · Approved{' '}
          <time dateTime={revision.approvedAt} title="Approval time">
            {approval}
          </time>
        </p>
        <dl className={review.overview}>
          <div>
            <dt>{weeks === null ? 'Estimated horizon' : 'Legacy strategy period'}</dt>
            <dd>
              {'endDate' in revision.macroPlan
                ? `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`
                : revision.macroPlan.estimatedHorizon
                  ? `Estimated ${revision.macroPlan.estimatedHorizon.minWeeks}–${revision.macroPlan.estimatedHorizon.maxWeeks} weeks`
                  : 'Estimate unavailable'}
              <small>
                {'endDate' in revision.macroPlan
                  ? `${date(revision.macroPlan.startDate)} – ${date(revision.macroPlan.endDate)}`
                  : `Starts ${date(revision.macroPlan.startDate)} · estimates may change`}
              </small>
            </dd>
          </div>
          {revision.constraints.eventDate && (
            <div>
              <dt>Confirmed event</dt>
              <dd>{date(revision.constraints.eventDate)}</dd>
            </div>
          )}
          <div>
            <dt>Training schedule</dt>
            <dd>{revision.constraints.sessionsPerWeek} sessions/week</dd>
          </div>
          <div>
            <dt>Saved workouts</dt>
            <dd>
              {sessions} {sessions === 1 ? 'session' : 'sessions'}
              <small>
                {date(revision.detailWindow.startDate)} – {date(revision.detailWindow.endDate)}
              </small>
            </dd>
          </div>
        </dl>
      </Card>
      <Card as="section" className={styles.card} aria-labelledby="saved-plan-phases">
        <TrainingPhases
          phases={revision.macroPlan.phases}
          today={data.canUpdate ? revision.today : undefined}
          headingId="saved-plan-phases"
        />
        <details className={review.prose}>
          <summary>Read training strategy</summary>
          <p>{revision.macroPlan.strategy}</p>
          {'confidence' in revision.macroPlan && (
            <>
              <p>Estimate confidence: {revision.macroPlan.confidence}</p>
              <ul>
                {revision.macroPlan.unknowns.map((unknown, index) => (
                  <li key={index}>{unknown}</li>
                ))}
              </ul>
            </>
          )}
        </details>
      </Card>
      <Card as="section" className={styles.card} aria-labelledby="saved-plan-schedule">
        <SectionHeading
          icon={CalendarDays}
          title="Saved schedule"
          id="saved-plan-schedule"
          iconVariant="plain"
        />
        <p>Select a workout to see its steps. This saved calendar is read-only.</p>
        <ReadOnlyTrainingCalendar
          key={revision.id}
          workouts={revision.workouts}
          detailWindow={revision.detailWindow}
          timezone={revision.constraints.timezone}
          today={revision.today}
        />
      </Card>
    </main>
  )
}
