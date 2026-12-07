'use client'

import { CalendarDays, Layers, TriangleAlert, Flag } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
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
import detailStyles from '../plan-detail.module.scss'
import { TrainingPhases } from '../training-phases'

type Preview = Extract<PlanImportResult, { valid: true }>['preview']
const trainingNotes: Record<string, string> = {
  limited_history:
    'Recent running history is limited. Start conservatively and review how the first sessions feel.',
  recorded_break: 'Recent records may not reflect your current training. Build back gradually.',
  limited_intensity_evidence:
    'Available records do not establish precise effort targets. Keep the starting sessions comfortable.',
  interval_evidence_limited:
    'Check that the repeated efforts and recoveries are comfortable for your current ability.',
  pace_comparability: 'Adjust prescribed pace for terrain, weather and how the session feels.',
  duration_unknown:
    'Some session durations cannot be estimated from their steps. Check those sessions against your available time.',
}

export function PlanReview({
  preview,
  timezone,
  goalName = 'Training goal',
  sessionsPerWeek,
  measurementSystem = 'METRIC',
  assessmentRecommendation,
  goalAssessment,
  eventDate,
}: {
  preview: Preview
  timezone: string
  goalName?: string
  sessionsPerWeek?: number
  measurementSystem?: MeasurementSystem
  assessmentRecommendation?: GoalFeasibility['assessmentRecommendation']
  goalAssessment?: GoalFeasibility
  eventDate?: string | null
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
  const first = ordered[0]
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
            <dt>{'endDate' in macro ? 'Legacy strategy period' : 'Estimated horizon'}</dt>
            <dd>
              {'endDate' in macro
                ? `${date(macro.startDate)} – ${date(macro.endDate)} (legacy strategy)`
                : macro.estimatedHorizon
                  ? `Estimated ${macro.estimatedHorizon.minWeeks}–${macro.estimatedHorizon.maxWeeks} weeks · ${macro.confidence} confidence`
                  : 'Estimate unavailable'}
            </dd>
          </div>
          <div>
            <dt>Training schedule</dt>
            <dd>
              {sessionsPerWeek ? `${sessions(sessionsPerWeek)}/week` : sessions(schedule.length)}
            </dd>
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
        {response.mode === 'initial' &&
          first &&
          assessmentRecommendation === 'optional_easy_session' && (
            <aside className={reviewStyles.assessment}>
              <strong>Start with an easy assessment</strong>
              <p>
                First session: {first.definition.name}, {date(first.scheduledDate)}. A short,
                controlled easy run–walk can help gather current evidence. Check that this first
                workout suits that purpose, or ask ChatGPT for a gentler starting session.
              </p>
              <p>
                After you choose Garmin Sync now, upcoming workouts can be reviewed with the new
                evidence. One session does not establish precise training zones.
              </p>
            </aside>
          )}
        <ReadOnlyTrainingCalendar
          key={preview.requestId}
          workouts={schedule}
          detailWindow={response.detailWindow}
          timezone={timezone}
          today={calendarToday(timezone)}
          proposed
        />
        {(checks.information.length > 0 || !!response.warnings?.length) && (
          <details className={reviewStyles.prose}>
            <summary>Additional training notes</summary>
            {checks.information.length > 0 && (
              <ul>
                {[...new Set(checks.information.map((w) => w.code))].map((code) => (
                  <li key={code}>{trainingNotes[code]}</li>
                ))}
              </ul>
            )}
            {!!response.warnings?.length && (
              <details>
                <summary>Notes from ChatGPT</summary>
                <ul>
                  {response.warnings.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              </details>
            )}
          </details>
        )}
      </Card>
    </div>
  )
}

export function RefreshChanges({
  changes,
  proposedLabel = 'Proposed',
}: {
  changes: RefreshDiff[]
  proposedLabel?: string
}) {
  const locale = useBrowserLocale()
  const date = (value: string) => formatLocalDate(value, locale)
  const changed = changes.filter((change) => change.kind !== 'unchanged')
  const unchanged = changes.filter((change) => change.kind === 'unchanged')
  const labels = {
    created: 'Added',
    changed: 'Updated',
    canceled: 'Canceled',
    unchanged: 'Unchanged',
  }
  return (
    <>
      <p>
        {(['created', 'changed', 'canceled'] as const)
          .map(
            (kind) =>
              `${changes.filter((change) => change.kind === kind).length} ${labels[kind].toLowerCase()}`,
          )
          .join(' · ')}
      </p>
      {changed.map((change) => (
        <details key={change.workoutId} className={styles.day}>
          <summary>
            {labels[change.kind]}: {change.after.definition.name} ·{' '}
            {date(change.after.scheduledDate)}
          </summary>
          <div className={detailStyles.comparison}>
            <section>
              <h3>Before</h3>
              {change.before ? (
                <>
                  <p>
                    {change.before.definition.name} · {date(change.before.scheduledDate)} ·{' '}
                    {change.before.cancelled ? 'Canceled' : 'Scheduled'}
                  </p>
                  <Badge>{change.before.definition.sport.toLowerCase()}</Badge>
                  <WorkoutSteps nodes={change.before.definition.steps} />
                </>
              ) : (
                <p>No session scheduled.</p>
              )}
            </section>
            <section>
              <h3>{proposedLabel}</h3>
              <p>
                {change.after.definition.name} · {date(change.after.scheduledDate)} ·{' '}
                {change.after.cancelled ? 'Canceled' : 'Scheduled'}
              </p>
              <Badge>{change.after.definition.sport.toLowerCase()}</Badge>
              <WorkoutSteps nodes={change.after.definition.steps} />
            </section>
          </div>
        </details>
      ))}
      {unchanged.length > 0 && (
        <details className={styles.day}>
          <summary>Unchanged sessions ({unchanged.length})</summary>
          <ul>
            {unchanged.map((change) => (
              <li key={change.workoutId}>
                {change.after.definition.name} · {date(change.after.scheduledDate)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
