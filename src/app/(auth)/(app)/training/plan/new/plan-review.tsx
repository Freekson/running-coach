'use client'

import { useState } from 'react'
import { CalendarDays, ChevronRight, Layers, TriangleAlert, Flag } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { calendarToday } from '@/lib/training-calendar'
import { addHealthDays } from '@/lib/health-history'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { MeasurementSystem } from '@/lib/measurement-system'
import type { GoalFeasibility } from '@/lib/goal-feasibility'
import { ReadOnlyTrainingCalendar } from '@/components/training/TrainingCalendar/read-only-calendar'
import { WorkoutSteps } from '@/components/training/TrainingCalendar/workout-steps'
import type { PlanImportResult, RefreshDiff, TrainingWarning } from '@/lib/plan-import'
import { estimateWorkout, formatDuration } from '@/lib/workout-estimate'
import { summarizeTrainingChecks } from './plan-review-summary'
import styles from './plan-wizard.module.scss'
import reviewStyles from './plan-review.module.scss'
import { TrainingPhases } from '../training-phases'

type Preview = Extract<PlanImportResult, { valid: true }>['preview']
type RefreshWorkout = RefreshDiff['after']
type ReviewChange = {
  key: string
  kind: 'added' | 'changed' | 'removed'
  before: RefreshWorkout | null
  after: RefreshWorkout | null
}
function reviewChanges(changes: RefreshDiff[]): ReviewChange[] {
  const created = changes.filter((change) => change.kind === 'created')
  const pairedCreated = new Set<string>()
  const result: ReviewChange[] = []

  for (const change of changes) {
    if (change.kind === 'unchanged' || change.kind === 'created') continue
    if (change.kind === 'canceled') {
      const before = change.before ?? change.after
      const replacement = created.find(
        (candidate) =>
          !pairedCreated.has(candidate.workoutId) &&
          candidate.after.scheduledDate === before.scheduledDate,
      )
      if (replacement) {
        pairedCreated.add(replacement.workoutId)
        result.push({
          key: `changed-${change.workoutId}-${replacement.workoutId}`,
          kind: 'changed',
          before,
          after: replacement.after,
        })
      } else {
        result.push({
          key: `removed-${change.workoutId}`,
          kind: 'removed',
          before,
          after: null,
        })
      }
      continue
    }
    result.push({
      key: `changed-${change.workoutId}`,
      kind: 'changed',
      before: change.before,
      after: change.after,
    })
  }

  for (const change of created) {
    if (pairedCreated.has(change.workoutId)) continue
    result.push({
      key: `added-${change.workoutId}`,
      kind: 'added',
      before: null,
      after: change.after,
    })
  }

  return result.sort((a, b) => {
    const aDate = a.after?.scheduledDate ?? a.before?.scheduledDate ?? ''
    const bDate = b.after?.scheduledDate ?? b.before?.scheduledDate ?? ''
    return aDate.localeCompare(bDate) || a.key.localeCompare(b.key)
  })
}

function ChangeWorkout({
  workout,
  title = workout.definition.name,
  date,
}: {
  title?: string
  workout: RefreshWorkout
  date?: string
}) {
  return (
    <section className={reviewStyles.changeWorkout}>
      <h3>{title}</h3>
      {date && (
        <p>
          {workout.definition.name} · {date} · {workout.cancelled ? 'Canceled' : 'Scheduled'}
        </p>
      )}
      <Badge>{workout.definition.sport.toLowerCase()}</Badge>
      <WorkoutSteps nodes={workout.definition.steps} />
    </section>
  )
}
export function PlanReview({
  preview,
  timezone,
  goalName = 'Training goal',
  measurementSystem = 'METRIC',
  goalAssessment,
  eventDate,
  ongoing = false,
}: {
  preview: Preview
  timezone: string
  goalName?: string
  measurementSystem?: MeasurementSystem
  goalAssessment?: GoalFeasibility
  eventDate?: string | null
  ongoing?: boolean
}) {
  const locale = useBrowserLocale()
  const response = preview.response
  if (response.mode === 'refresh' && !preview.refresh)
    return (
      <Card className={styles.stack}>
        <p role="alert">
          Reload and validate this update against the saved plan to inspect its changes.
        </p>
      </Card>
    )
  const macro = preview.refresh?.macroPlan ?? response.macroPlan
  const schedule =
    response.mode === 'initial'
      ? response.workouts
      : preview.refresh!.schedule.filter((w) => !w.cancelled)
  const ordered = [...schedule].sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))
  const date = (value: string) => formatLocalDate(value, locale)
  const sessions = (count: number) => `${count} ${count === 1 ? 'session' : 'sessions'}`
  const distance = (meters: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
      meters / (measurementSystem === 'IMPERIAL' ? 1609.344 : 1000),
    ) + (measurementSystem === 'IMPERIAL' ? ' mi' : ' km')
  const firstWeek = schedule.filter(
    (w) =>
      w.scheduledDate >= response.detailWindow.startDate &&
      w.scheduledDate <= addHealthDays(response.detailWindow.startDate, 6),
  )
  const estimates = firstWeek.map((w) => estimateWorkout(w.definition))
  const duration = estimates.reduce((sum, e) => sum + e.durationSeconds.min, 0)
  const durationIncomplete = estimates.some(
    (e) => e.durationSeconds.incomplete || e.durationSeconds.min !== e.durationSeconds.max,
  )
  const durationLabel = durationIncomplete
    ? duration > 0
      ? `At least ${formatDuration(duration)}`
      : 'See session details'
    : formatDuration(duration)
  const checks = summarizeTrainingChecks(preview.warnings)
  function comparison(warning: TrainingWarning) {
    const format = (value: number) =>
      warning.evidence.unit === 'm'
        ? distance(value)
        : warning.evidence.unit === 's'
          ? formatDuration(value)
          : warning.evidence.unit === 's/km'
            ? formatDuration(value) + '/km'
            : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)
    const proposed = warning.evidence.proposed,
      observed = warning.evidence.observed
    if (warning.code === 'duration_unknown')
      return observed === null ? null : `Session limit: ${format(observed)}`
    return proposed !== null && observed !== null
      ? `Planned ${format(proposed)} · recent recorded ${format(observed)}`
      : null
  }
  return (
    <div className={reviewStyles.review}>
      <Card as="section" className={styles.stack} aria-labelledby="plan-overview-heading">
        <div className={reviewStyles.cardHeading}>
          <SectionHeading
            icon={Flag}
            title="Your training plan"
            id="plan-overview-heading"
            iconVariant="plain"
          />
          <ButtonLink href="#plan-review-calendar" variant="secondary">
            View workouts
          </ButtonLink>
        </div>
        <h3>{goalName}</h3>
        {goalAssessment?.status === 'caution' && <p role="status">{goalAssessment.message}</p>}
        <dl className={reviewStyles.overview}>
          <div>
            <dt>
              {ongoing
                ? 'Plan duration'
                : 'endDate' in macro
                  ? 'Legacy strategy period'
                  : 'Estimated horizon'}
            </dt>
            <dd>
              {ongoing
                ? 'Ongoing'
                : 'endDate' in macro
                  ? `${date(macro.startDate)} – ${date(macro.endDate)} (legacy strategy)`
                  : macro.estimatedHorizon
                    ? `Estimated ${macro.estimatedHorizon.minWeeks}–${macro.estimatedHorizon.maxWeeks} weeks · ${macro.confidence} confidence`
                    : 'Estimate unavailable'}
            </dd>
          </div>
          <div>
            <dt>Training schedule</dt>
            <dd>{sessions(schedule.length)} in this window</dd>
          </div>
          {eventDate && (
            <div>
              <dt>Confirmed event</dt>
              <dd>{date(eventDate)}</dd>
            </div>
          )}
          <div>
            <dt>Planned first 7 days</dt>
            <dd>
              {durationLabel}
              <small>{sessions(firstWeek.length)}</small>
            </dd>
          </div>
        </dl>
      </Card>
      <Card as="section" className={styles.stack} aria-labelledby="plan-phases-heading">
        <TrainingPhases
          phases={macro.phases}
          today={calendarToday(timezone)}
          headingId="plan-phases-heading"
          description={
            preview.refresh
              ? 'endDate' in macro
                ? 'Your approved legacy strategy stays the same. This update changes upcoming workouts.'
                : 'This update can revise estimates and upcoming workouts. Earlier versions stay unchanged.'
              : undefined
          }
        />
        {macro.strategy && (
          <details className={reviewStyles.prose}>
            <summary>Read training strategy</summary>
            <p>{macro.strategy}</p>
            {'confidence' in macro && (
              <>
                <p>Estimate confidence: {macro.confidence}</p>
                <ul>
                  {macro.unknowns.map((unknown, index) => (
                    <li key={index}>{unknown}</li>
                  ))}
                </ul>
              </>
            )}
          </details>
        )}
      </Card>
      {checks.concerns.length > 0 && (
        <Card as="section" className={styles.stack} aria-labelledby="plan-concerns-heading">
          <SectionHeading
            icon={TriangleAlert}
            title="Check before saving"
            id="plan-concerns-heading"
            iconVariant="plain"
          />
          <ul className={reviewStyles.concerns}>
            {checks.concerns.map((concern) => (
              <li key={concern.warnings[0].id}>
                <h3>{concern.title}</h3>
                <p>{concern.message}</p>
                <details>
                  <summary>View affected training</summary>
                  <ul>
                    {concern.warnings.map((warning) => {
                      const values = comparison(warning)
                      const affected = ordered.filter((w) =>
                        warning.workoutIds.includes(w.workoutId),
                      )
                      return (
                        <li key={warning.id}>
                          {warning.evidence.window && (
                            <p>
                              {date(warning.evidence.window.startDate)} –{' '}
                              {date(warning.evidence.window.endDate)}
                            </p>
                          )}
                          {values && <p>{values}</p>}
                          {affected.length > 0 && (
                            <ul>
                              {affected.map((w) => (
                                <li key={w.workoutId}>
                                  {date(w.scheduledDate)} · {w.definition.name}
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {preview.refresh && (
        <Card className={styles.stack}>
          <SectionHeading icon={Layers} title="Changes to your current plan" iconVariant="plain" />
          <p>
            {preview.refresh.retainedOutsideWindow}{' '}
            {preview.refresh.retainedOutsideWindow === 1
              ? 'workout outside this window stays'
              : 'workouts outside this window stay'}{' '}
            unchanged.
          </p>
          <RefreshChanges changes={preview.refresh.changes} />
        </Card>
      )}
      <Card
        as="section"
        id="plan-review-calendar"
        tabIndex={-1}
        className={styles.stack}
        aria-labelledby="plan-workouts-heading"
      >
        <SectionHeading
          icon={CalendarDays}
          title={response.mode === 'initial' ? 'Your first workouts' : 'Upcoming workouts'}
          id="plan-workouts-heading"
          iconVariant="plain"
        />
        <p>
          {date(response.detailWindow.startDate)} – {date(response.detailWindow.endDate)} ·{' '}
          {sessions(schedule.length)}. Select a workout to see its steps.
        </p>
        <ReadOnlyTrainingCalendar
          key={preview.requestId}
          workouts={schedule}
          detailWindow={response.detailWindow}
          timezone={timezone}
          today={calendarToday(timezone)}
          proposed
        />
      </Card>
    </div>
  )
}

export function RefreshChanges({ changes }: { changes: RefreshDiff[] }) {
  const locale = useBrowserLocale()
  const date = (value: string) => formatLocalDate(value, locale)
  const [selectedChange, setSelectedChange] = useState<ReviewChange>()
  const visibleChanges = reviewChanges(changes)
  const labels = {
    added: 'Added',
    changed: 'Changed',
    removed: 'Removed',
  }
  const count = (kind: ReviewChange['kind']) =>
    visibleChanges.filter((change) => change.kind === kind).length
  const summary = [
    count('added') > 0 ? `${count('added')} added` : null,
    count('changed') > 0 ? `${count('changed')} changed` : null,
    count('removed') > 0 ? `${count('removed')} removed` : null,
  ].filter(Boolean)
  const unchanged = changes.filter((change) => change.kind === 'unchanged').length
  const selectedWorkout = selectedChange?.after ?? selectedChange?.before
  const comparingWorkouts = Boolean(selectedChange?.before && selectedChange.after)

  return (
    <>
      <p className={reviewStyles.changeSummary}>
        {summary.length > 0 ? summary.join(' · ') : 'No upcoming workouts changed.'}
        {unchanged > 0 && ` · ${unchanged} unchanged`}
      </p>
      {visibleChanges.length > 0 && (
        <div className={reviewStyles.changeList}>
          {visibleChanges.map((change) => {
            const workout = change.after ?? change.before!
            const beforeName = change.before?.definition.name
            const afterName = change.after?.definition.name
            const name =
              change.kind === 'changed' && beforeName && afterName && beforeName !== afterName
                ? `${beforeName} → ${afterName}`
                : workout.definition.name
            return (
              <button
                type="button"
                className={reviewStyles.changeRow}
                key={change.key}
                onClick={() => setSelectedChange(change)}
              >
                <span className={reviewStyles.changeType}>{labels[change.kind]}</span>
                <span className={reviewStyles.changeDetails}>
                  <strong>{name}</strong>
                  <small>{date(workout.scheduledDate)}</small>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      )}
      {unchanged > 0 && (
        <p className={reviewStyles.unchangedNote}>Unchanged workouts are not shown here.</p>
      )}
      {selectedChange && selectedWorkout && (
        <Dialog
          open
          size={comparingWorkouts ? 'wide' : 'default'}
          scroll="body"
          title={`${labels[selectedChange.kind]} · ${date(selectedWorkout.scheduledDate)}`}
          onClose={() => setSelectedChange(undefined)}
        >
          {selectedChange.before && selectedChange.after ? (
            <div className={reviewStyles.changeComparison}>
              <ChangeWorkout
                title="Before"
                workout={selectedChange.before}
                date={date(selectedChange.before.scheduledDate)}
              />
              <ChangeWorkout
                title="After"
                workout={selectedChange.after}
                date={date(selectedChange.after.scheduledDate)}
              />
            </div>
          ) : (
            <ChangeWorkout workout={selectedWorkout} />
          )}
        </Dialog>
      )}
    </>
  )
}
