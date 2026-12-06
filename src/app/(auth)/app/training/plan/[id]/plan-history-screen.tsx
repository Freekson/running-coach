'use client'

import { BackLink } from '@/components/ui/BackLink'

import type { ReactNode } from 'react'
import { CalendarDays, Flag, Layers } from 'lucide-react'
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
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { PlanContent } from '@/schemas/plan-content.v1'
import type { PlanConstraints } from '@/lib/plan-constraints'
import { RevisionSnapshot } from './revision-snapshot'
import styles from '../plan-detail.module.scss'
import review from '../new/plan-review.module.scss'

export type PlanHistoryData = {
  planId: string
  currentRevisionId: string | null
  canUpdate: boolean
  outcome?: 'Completed' | 'Canceled'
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
  }
}

export function PlanHistoryScreen({
  data,
  onSelectVersion,
  pending = false,
  publication,
}: {
  data: PlanHistoryData
  onSelectVersion: (revisionId: string) => void
  pending?: boolean
  publication?: ReactNode
}) {
  const locale = useBrowserLocale()
  const { revision } = data
  const current = revision.id === data.currentRevisionId
  const date = (value: string) => formatLocalDate(value, locale)
  const weeks = Math.ceil(
    (Date.parse(revision.macroPlan.endDate) - Date.parse(revision.macroPlan.startDate) + 86400000) /
      604800000,
  )
  const sessions = revision.workouts.filter(
    (workout) =>
      !workout.cancelled &&
      !workout.skipped &&
      workout.scheduledDate >= revision.detailWindow.startDate &&
      workout.scheduledDate <= revision.detailWindow.endDate,
  ).length
  const approval = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: revision.constraints.timezone,
  }).format(new Date(revision.approvedAt))
  return (
    <main className={`${styles.screen} ${review.review}`} aria-busy={pending || undefined}>
      <div className={styles.actions}>
        <BackLink href="/app/plans">Back to Plans</BackLink>
      </div>
      <header>
        <h1 id="plan-history">Plan history</h1>
        <p>Browse saved versions. Viewing an earlier version keeps your current plan unchanged.</p>
      </header>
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
            <ButtonLink
              href={`/app/training/plan/refresh?planId=${data.planId}`}
              disabled={pending}
            >
              Update plan
            </ButtonLink>
          )}
          {!current && data.currentRevisionId && (
            <ButtonLink
              variant="secondary"
              href={`/app/training/plan/${data.planId}`}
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
          <time dateTime={revision.approvedAt} title="Plan local time">
            {approval}
          </time>
        </p>
        <dl className={review.overview}>
          <div>
            <dt>Full plan</dt>
            <dd>
              {weeks} {weeks === 1 ? 'week' : 'weeks'}
              <small>
                {date(revision.macroPlan.startDate)} – {date(revision.macroPlan.endDate)}
              </small>
            </dd>
          </div>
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
        <SectionHeading
          icon={Layers}
          title="Training phases"
          id="saved-plan-phases"
          iconVariant="plain"
        />
        <ol className={review.phases}>
          {revision.macroPlan.phases.map((phase, index) => (
            <li key={index}>
              <span className={review.phaseNumber} aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <h3>{phase.label}</h3>
                <p>
                  {date(phase.startDate)} – {date(phase.endDate)}
                </p>
                {phase.notes && (
                  <details>
                    <summary>Phase details</summary>
                    <p>{phase.notes}</p>
                  </details>
                )}
              </div>
            </li>
          ))}
        </ol>
        <details className={review.prose}>
          <summary>Read training strategy</summary>
          <p>{revision.macroPlan.strategy}</p>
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
      {current && data.canUpdate && !data.outcome && publication}
    </main>
  )
}
