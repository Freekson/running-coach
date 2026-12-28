'use client'

import { useAthleteTimezoneReady } from '@/lib/use-athlete-timezone'
import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { Activity, ArrowRight, CalendarDays, Footprints } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { HealthSnapshot } from '@/components/health/HealthSnapshot'
import { HealthSyncPanel } from '@/components/health/HealthSyncPanel'
import type { HealthSnapshotData } from '@/lib/health-snapshot'
import {
  activitySportLabel,
  formatActivityMetrics,
  type ActivityHistoryRow,
} from '@/lib/activity-history'
import {
  dashboardGreeting,
  type DashboardActivityOverview,
  type DashboardNextWorkout,
} from '@/lib/dashboard'
import { addCalendarDays } from '@/lib/training-calendar'
import { unavailableGarminSyncState, type GarminSyncState } from '@/lib/garmin-sync-state'
import type { MeasurementSystem } from '@/lib/measurement-system'
import { SessionDetailsDialog, type ScheduleSession } from '@/components/training/TrainingCalendar'
import { ActivitySyncPanel } from '../training/activity-sync-panel'
import { TrainingOverview, TrainingSummary } from './training-overview'
import { DashboardSkeleton } from './dashboard-skeleton'
import styles from './dashboard.module.scss'

export type DashboardContentProps = {
  assessmentRefinements?: ReactNode
  asOfInstant: string
  timezone: string
  name?: string
  system: MeasurementSystem
  overview: DashboardActivityOverview | null
  recent: ActivityHistoryRow[] | null
  health: HealthSnapshotData | null
  trainingSync?: GarminSyncState | null
  healthSync?: GarminSyncState | null
  healthInitialImportReady?: boolean
  nextWorkout?: DashboardNextWorkout | null
  pausedPlanId?: string | null
}

function SectionError({ title }: { title: string }) {
  return (
    <Card className={styles.card}>
      <h2>{title} unavailable</h2>
      <p>Your saved data could not be loaded.</p>
      <Link href="/">Try again</Link>
    </Card>
  )
}

function RecentActivitiesCard({
  recent,
  system,
  timezone,
}: {
  recent: ActivityHistoryRow[] | null
  system: MeasurementSystem
  timezone: string
}) {
  if (!recent) return <SectionError title="Recent activities" />
  return (
    <Card as="section" className={styles.card} aria-labelledby="recent-activities-heading">
      <div className={styles.cardHeader}>
        <SectionHeading icon={Activity} id="recent-activities-heading" title="Recent activities" />
        <Link href="/training" className={styles.inlineLink}>
          View all <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
        </Link>
      </div>
      {recent.length ? (
        <ul className={styles.activities}>
          {recent.map((row) => {
            const metrics = formatActivityMetrics(row, system)
            const sport = activitySportLabel(row.sport, row.sourceSport)
            const Icon = row.sport === 'RUNNING' ? Footprints : Activity
            return (
              <li key={row.id}>
                <Link href={`/training/${row.id}`} className={styles.activity}>
                  <span className={styles.activityIcon}>
                    <Icon size={20} strokeWidth={2} aria-hidden="true" />
                  </span>
                  <span className={styles.activityTitle}>
                    <strong>{row.title || `${sport} activity`}</strong>
                    <span>
                      {sport} ·{' '}
                      <time dateTime={row.startedAt}>
                        {new Intl.DateTimeFormat('en-US', {
                          timeZone: timezone,
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        }).format(new Date(row.startedAt))}
                      </time>
                    </span>
                  </span>
                  <dl className={styles.activityMetrics}>
                    {[
                      { title: 'Distance', value: metrics.distance },
                      { title: 'Duration', value: metrics.duration },
                      {
                        title: row.sport === 'RUNNING' ? 'Pace' : 'Speed',
                        value: metrics.paceOrSpeed,
                      },
                      { title: 'Avg HR', value: metrics.heartRate },
                    ].map((metric) => (
                      <div key={metric.title}>
                        <dt>{metric.title}</dt>
                        <dd>{metric.value}</dd>
                      </div>
                    ))}
                  </dl>
                  <ArrowRight size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                </Link>
              </li>
            )
          })}
        </ul>
      ) : (
        <div className={styles.empty}>
          <h3>No activities yet</h3>
          <p>Import your Garmin activities in Settings to see your recent sessions.</p>
          <Link href="/settings#garmin-data-import-heading">Garmin Data Import</Link>
        </div>
      )}
    </Card>
  )
}

export function DashboardContent({
  asOfInstant,
  timezone,
  name,
  system,
  overview,
  recent,
  health,
  assessmentRefinements,
  trainingSync,
  healthSync,
  healthInitialImportReady = true,
  nextWorkout,
  pausedPlanId,
}: DashboardContentProps) {
  const [showNextWorkout, setShowNextWorkout] = useState(false)
  const timezoneReady = useAthleteTimezoneReady(timezone)
  if (!timezoneReady) return <DashboardSkeleton />
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(asOfInstant))
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(
    new Date(asOfInstant),
  )
  const nextSession: ScheduleSession | null = nextWorkout
    ? {
        id: nextWorkout.id,
        name: nextWorkout.name,
        date: nextWorkout.date,
        timezone: nextWorkout.timezone,
        definition: nextWorkout.definition,
        status: 'planned',
      }
    : null

  return (
    <main className={`app-page ${styles.page}`}>
      <header className={styles.header}>
        <div className={styles.headerCopy}>
          <time dateTime={asOfInstant}>{date}</time>
          <h1>
            {dashboardGreeting(asOfInstant, timezone, name)} <span aria-hidden="true">👋</span>
          </h1>
          <p>Here&apos;s your training overview.</p>
        </div>
        {(trainingSync !== undefined || healthSync !== undefined) && (
          <div className={styles.headerActions} aria-label="Dashboard synchronization">
            <ActivitySyncPanel initial={trainingSync ?? unavailableGarminSyncState} compact />
            <HealthSyncPanel
              initial={healthSync ?? unavailableGarminSyncState}
              initialImportReady={healthInitialImportReady}
              compact
            />
          </div>
        )}
      </header>
      {assessmentRefinements}
      <div className={styles.overviewSummary}>
        {overview ? (
          <TrainingSummary data={overview} system={system} />
        ) : (
          <div className={styles.overviewError}>
            <SectionError title="Training overview" />
          </div>
        )}
      </div>
      <div className={styles.dashboardColumns}>
        <div className={styles.dashboardColumn}>
          {overview ? (
            <TrainingOverview data={overview} system={system} includeSummary={false} />
          ) : (
            <SectionError title="Training progress" />
          )}
          <HealthSnapshot
            data={health}
            asOfInstant={asOfInstant}
            variant="compact"
            className={styles.fullWidthCard}
          />
        </div>
        <div className={styles.dashboardColumn}>
          <Card
            as="section"
            className={`${styles.card} ${styles.next}`}
            aria-labelledby="next-workout-heading"
          >
            <div className={styles.nextHeader}>
              <SectionHeading
                icon={CalendarDays}
                id="next-workout-heading"
                title={pausedPlanId ? 'Plan paused' : 'Next workout'}
              />
              {pausedPlanId ? (
                <Link
                  className={styles.inlineLink}
                  href={`/training/plan/refresh?planId=${pausedPlanId}`}
                >
                  Resume plan <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
                </Link>
              ) : (
                nextWorkout && (
                  <Link className={styles.inlineLink} href={`/training/plan/${nextWorkout.planId}`}>
                    Open plan <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
                  </Link>
                )
              )}
            </div>
            {pausedPlanId ? null : nextWorkout ? (
              <button
                type="button"
                className={styles.nextWorkout}
                onClick={() => setShowNextWorkout(true)}
                aria-haspopup="dialog"
                aria-label={`View ${nextWorkout.name} details`}
              >
                <div className={styles.nextWorkoutCopy}>
                  <span className={styles.nextWorkoutDate}>
                    {nextWorkout.date === today
                      ? 'Today'
                      : nextWorkout.date === addCalendarDays(today, 1)
                        ? 'Tomorrow'
                        : new Intl.DateTimeFormat('en-US', {
                            weekday: 'long',
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                            timeZone: 'UTC',
                          }).format(new Date(`${nextWorkout.date}T12:00:00Z`))}
                  </span>
                  <h3>{nextWorkout.name}</h3>
                  <p>
                    {activitySportLabel(nextWorkout.sport)} · {nextWorkout.planName}
                  </p>
                </div>
              </button>
            ) : (
              <div className={styles.empty}>
                <CalendarDays size={20} strokeWidth={2} aria-hidden="true" />
                <h3>No upcoming workout</h3>
                <p>Create a plan or schedule workouts to see your next session here.</p>
                <Link href="/calendar">Open training calendar</Link>
              </div>
            )}
          </Card>
          <RecentActivitiesCard recent={recent} system={system} timezone={timezone} />
        </div>
      </div>
      <SessionDetailsDialog
        session={showNextWorkout ? nextSession : null}
        onClose={() => setShowNextWorkout(false)}
      />
    </main>
  )
}
