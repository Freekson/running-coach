'use client'

import Link from 'next/link'
import { useId, useState, type ReactNode } from 'react'
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Activity,
  Timer,
  Route,
  Gauge,
  Moon,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Dialog } from '@/components/ui/Dialog'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import {
  adjacentCalendarDate,
  addCalendarDays,
  calendarRange,
  isPausedDay,
  type CalendarActivity,
  type CalendarQuery,
} from '@/lib/training-calendar'
import type { PlanPause } from '@/lib/plan-lifecycle'
import { estimateWorkout, formatEstimate } from '@/lib/workout-estimate'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import { WorkoutSteps } from './workout-steps'
import { CalendarSkeleton } from './calendar-skeleton'
import styles from './TrainingCalendar.module.scss'

export type ScheduleSession = {
  id: string
  name: string
  date: string
  timezone: string
  definition: WorkoutDefinition
  status: 'planned' | 'completed' | 'missed' | 'cancelled' | 'skipped' | 'proposed' | 'saved'
  providerCancellationRequired?: boolean
  providerRecoveryRequired?: boolean
  locked?: boolean
  movedFrom?: string | null
  activity?: { id: string; title: string } | null
}
export type ScheduleDay = {
  date: string
  sessions: ScheduleSession[]
  activities: CalendarActivity[]
  rest: boolean
}
export type CalendarNavigation = { date: string; view: CalendarQuery['view'] }
export type ScheduleCalendarProps = CalendarNavigation & {
  days: ScheduleDay[]
  today: string
  pauses?: PlanPause[]
  onNavigate: (value: CalendarNavigation) => void
  busy?: boolean
  renderSessionActions?: (session: ScheduleSession, closeDetails: () => void) => ReactNode
}

const statusLabels = {
  planned: 'Planned',
  completed: 'Completed',
  missed: 'Missed',
  cancelled: 'Canceled',
  skipped: 'Skipped',
  proposed: 'Proposed',
  saved: 'Saved',
} as const
const views = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
] as const
export function calendarDateLabel(date: string, locale: string) {
  return formatLocalDate(date, locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

function SessionSummary({ definition }: { definition: WorkoutDefinition }) {
  const estimate = estimateWorkout(definition)
  return (
    <>
      {[
        definition.sport.toLowerCase(),
        !estimate.durationSeconds.incomplete && estimate.durationSeconds.max > 0
          ? formatEstimate(estimate.durationSeconds, 'time')
          : null,
        !estimate.distanceMeters.incomplete && estimate.distanceMeters.max > 0
          ? formatEstimate(estimate.distanceMeters, 'distance')
          : null,
      ]
        .filter(Boolean)
        .join(' · ')}
    </>
  )
}

function SessionMetrics({ definition }: { definition: WorkoutDefinition }) {
  const estimate = estimateWorkout(definition)
  const free = (nodes: WorkoutDefinition['steps']): boolean =>
    nodes.every((node) => (node.type === 'repeat' ? free(node.steps) : node.target.type === 'free'))
  return (
    <div className={styles.metrics} role="group" aria-label="Workout summary">
      <span>
        <Activity size={18} strokeWidth={2} aria-hidden="true" />
        {definition.sport.charAt(0) + definition.sport.slice(1).toLowerCase()}
      </span>
      {!estimate.durationSeconds.incomplete && estimate.durationSeconds.max > 0 && (
        <span>
          <Timer size={18} strokeWidth={2} aria-hidden="true" />
          {formatEstimate(estimate.durationSeconds, 'time')}
        </span>
      )}
      {!estimate.distanceMeters.incomplete && estimate.distanceMeters.max > 0 && (
        <span>
          <Route size={18} strokeWidth={2} aria-hidden="true" />
          {formatEstimate(estimate.distanceMeters, 'distance')}
        </span>
      )}
      {free(definition.steps) && (
        <span>
          <Gauge size={18} strokeWidth={2} aria-hidden="true" />
          Free effort
        </span>
      )}
    </div>
  )
}

function statusTone(status: ScheduleSession['status']) {
  return status === 'completed'
    ? ('success' as const)
    : status === 'missed' || status === 'skipped'
      ? ('warning' as const)
      : status === 'planned' || status === 'proposed'
        ? ('info' as const)
        : ('neutral' as const)
}

function SessionCard({ session, onOpen }: { session: ScheduleSession; onOpen: () => void }) {
  const statusId = useId()
  return (
    <article
      className={styles.session}
      data-status={session.status}
      aria-label={`${session.name}: ${statusLabels[session.status]}`}
    >
      <button
        type="button"
        className={styles.sessionTrigger}
        onClick={onOpen}
        aria-label={`View ${session.name} details`}
        aria-describedby={statusId}
        title={statusLabels[session.status]}
        aria-haspopup="dialog"
      >
        <span id={statusId} className={styles.visuallyHidden}>
          {statusLabels[session.status]}
        </span>
        <span className={styles.sessionName}>{session.name}</span>
        <span className={styles.caption}>
          <SessionSummary definition={session.definition} />
        </span>
      </button>
      {session.status === 'skipped' && session.providerCancellationRequired && (
        <span className={styles.annotation}>Cancellation pending</span>
      )}
      {session.activity && (
        <Link className={styles.annotation} href={`/training/${session.activity.id}`}>
          Activity: {session.activity.title}
        </Link>
      )}
    </article>
  )
}

export function SessionDetailsDialog({
  session,
  onClose,
  actions,
}: {
  session: ScheduleSession | null
  onClose: () => void
  actions?: ReactNode
}) {
  const locale = useBrowserLocale()
  return (
    <Dialog
      size="wide"
      className={styles.workoutDialog}
      open={!!session}
      title={session?.name ?? 'Session details'}
      icon={<CalendarDays size={20} strokeWidth={2} aria-hidden="true" focusable="false" />}
      iconTone="success"
      onClose={onClose}
      actions={actions ? <div className={styles.sessionActions}>{actions}</div> : undefined}
    >
      {session && (
        <div className={styles.details}>
          <div className={styles.dateBlock} role="group" aria-label="Workout date">
            <div className={styles.metadata}>
              <CalendarDays size={18} strokeWidth={2} aria-hidden="true" />
              <time dateTime={session.date}>{formatLocalDate(session.date, locale)}</time>
              <Badge
                tone={statusTone(session.status)}
                className={session.status === 'skipped' ? styles.skippedBadge : undefined}
              >
                {statusLabels[session.status]}
              </Badge>
            </div>
            {session.movedFrom && (
              <p className={styles.caption}>
                Moved from{' '}
                <time dateTime={session.movedFrom}>
                  {formatLocalDate(session.movedFrom, locale)}
                </time>
              </p>
            )}
          </div>
          <SessionMetrics definition={session.definition} />
          {session.status === 'skipped' && session.providerCancellationRequired && (
            <p className={styles.providerNotice}>
              Cancellation in Intervals.icu is still pending. Review and confirm it separately; the
              published copy has not been marked as cancelled.
            </p>
          )}
          {session.providerRecoveryRequired && (
            <p className={styles.providerNotice}>
              Resolve the pending Intervals.icu delivery before skipping this workout.
            </p>
          )}
          <h3>Workout steps</h3>
          <WorkoutSteps nodes={session.definition.steps} />
        </div>
      )}
    </Dialog>
  )
}

export function ScheduleCalendar({
  date,
  view,
  today,
  pauses = [],
  days,
  onNavigate,
  busy = false,
  renderSessionActions,
}: ScheduleCalendarProps) {
  const locale = useBrowserLocale()
  const [details, setDetails] = useState<{ date: string; id: string } | null>(null)
  const session = days
    .find((day) => day.date === details?.date)
    ?.sessions.find((s) => s.id === details?.id)
  const range = calendarRange(date, view)
  const pausedDays = days.map((day) => isPausedDay(pauses, day.date, today))
  const detailActions = session
    ? renderSessionActions?.(session, () => setDetails(null))
    : undefined
  const title =
    view === 'month'
      ? formatLocalDate(date, locale, { month: 'long', year: 'numeric' })
      : `${formatLocalDate(range.start, locale)} – ${formatLocalDate(range.end, locale)}`
  return (
    <div className={styles.calendar} aria-busy={busy || undefined}>
      <header className={styles.toolbar}>
        <div className={styles.period}>
          <nav className={styles.navigation} aria-label="Calendar dates">
            <Button
              variant="secondary"
              disabled={busy}
              aria-label={`Previous ${view}`}
              onClick={() => onNavigate({ date: adjacentCalendarDate(date, view, -1), view })}
            >
              <ChevronLeft size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => onNavigate({ date: today, view })}
            >
              Today
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              aria-label={`Next ${view}`}
              onClick={() => onNavigate({ date: adjacentCalendarDate(date, view, 1), view })}
            >
              <ChevronRight size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            </Button>
          </nav>
          <h2 className={styles.periodTitle} aria-live="polite">
            {title}
          </h2>
        </div>
        <SegmentedControl
          label="Calendar view"
          options={views}
          value={view}
          disabled={busy}
          onChange={(next) => onNavigate({ date, view: next })}
        />
      </header>
      {busy ? (
        <CalendarSkeleton view={view} dayCount={range.dates.length} showToolbar={false} />
      ) : (
        <>
          <div className={styles.weekdays} aria-hidden="true">
            {Array.from({ length: 7 }, (_, index) => (
              <span key={index}>
                {formatLocalDate(addCalendarDays('2024-01-01', index), locale, {
                  weekday: 'short',
                })}
              </span>
            ))}
          </div>
          <div
            className={styles.days}
            aria-label={`${view === 'week' ? 'Weekly' : 'Monthly'} training calendar`}
          >
            {days.map((day, index) => (
              <section
                key={day.date}
                className={styles.day}
                aria-label={calendarDateLabel(day.date, locale)}
                data-today={day.date === today || undefined}
                data-other-month={
                  (view === 'month' && day.date.slice(0, 7) !== date.slice(0, 7)) || undefined
                }
              >
                <h3 className={styles.dayHeading}>
                  <time
                    className={styles.dayDate}
                    dateTime={day.date}
                    aria-current={day.date === today ? 'date' : undefined}
                  >
                    <span className={styles.mobileDate}>{calendarDateLabel(day.date, locale)}</span>
                    <span className={styles.dayNumber}>{Number(day.date.slice(8))}</span>
                  </time>
                </h3>
                {pausedDays[index] && (
                  <div
                    className={styles.pauseBand}
                    data-continuation={(index % 7 > 0 && pausedDays[index - 1]) || undefined}
                    data-continues={(index % 7 < 6 && pausedDays[index + 1]) || undefined}
                  >
                    <span>Plan paused</span>
                  </div>
                )}
                {day.sessions.map((item) => (
                  <SessionCard
                    key={item.id}
                    session={item}
                    onOpen={() => setDetails({ date: day.date, id: item.id })}
                  />
                ))}
                {day.activities.map((activity) => (
                  <article
                    key={activity.id}
                    className={styles.activity}
                    data-status={activity.linkedWorkoutId ? 'linked' : 'unlinked'}
                  >
                    <span className={styles.visuallyHidden}>
                      {activity.linkedWorkoutId ? 'Linked activity' : 'Unlinked activity'}
                    </span>
                    <Link
                      href={`/training/${activity.id}`}
                      aria-label={`${activity.title}: ${activity.linkedWorkoutId ? 'Linked activity' : 'Unlinked activity'}`}
                    >
                      {activity.title}
                    </Link>
                  </article>
                ))}
                {day.rest && !pausedDays[index] && (
                  <span
                    className={styles.rest}
                    role="img"
                    aria-label="Rest / recovery day"
                    title="Rest / recovery day"
                  >
                    <Moon size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                  </span>
                )}
              </section>
            ))}
          </div>
        </>
      )}
      <SessionDetailsDialog
        session={session ?? null}
        onClose={() => setDetails(null)}
        actions={detailActions}
      />
    </div>
  )
}
