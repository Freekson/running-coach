'use client'
import { useState } from 'react'
import { Activity, SlidersHorizontal } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Select } from '@/components/ui/Select'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { useToast } from '@/components/ui/Toast'
import { formatActivityMetrics } from '@/lib/activity-history'
import { formatDuration } from '@/lib/workout-estimate'
import type { MeasurementSystem } from '@/lib/measurement-system'
import type { ObservedAssessment, PlanAssessmentView, WorkoutFeedback } from '@/lib/plan-assessment'
import styles from './assessment.module.scss'

type Result = { success: true } | { success: false; error: string }
export type AssessmentActions = {
  onSave: (input: {
    planId: string
    expectedRevisionId: string
    workoutId: string
    activityId: string
    feedback: WorkoutFeedback | null
  }) => Promise<Result>
  onKeep: (input: {
    planId: string
    expectedRevisionId: string
    evidenceKey: string
  }) => Promise<Result>
}

function RecordedMetrics({
  result,
  system,
}: {
  result: ObservedAssessment
  system: MeasurementSystem
}) {
  const metrics = formatActivityMetrics(
    {
      sport: 'RUNNING',
      distanceMeters: result.distanceMeters,
      timerMs: result.durationBasis === 'timer' ? result.durationSeconds! * 1000 : null,
      elapsedMs: result.durationBasis === 'elapsed' ? result.durationSeconds! * 1000 : null,
      movingMs: null,
      avgSpeedMps: result.paceSecondsPerKm ? 1000 / result.paceSecondsPerKm : null,
      avgHrBpm: result.averageHrBpm,
    },
    system,
  )
  return (
    <>
      <p>
        Recorded Garmin Activity ·{' '}
        {result.reliable
          ? 'Usable recorded duration and distance'
          : 'Incomplete or inconsistent result'}
      </p>
      <dl className={styles.metrics}>
        <div>
          <dt>
            {result.durationBasis === 'timer'
              ? 'Timer duration'
              : result.durationBasis === 'elapsed'
                ? 'Elapsed duration'
                : 'Duration'}
          </dt>
          <dd>{metrics.duration}</dd>
        </div>
        <div>
          <dt>Distance</dt>
          <dd>{metrics.distance}</dd>
        </div>
        <div>
          <dt>Pace</dt>
          <dd>{result.paceSecondsPerKm === null ? '—' : metrics.paceOrSpeed}</dd>
        </div>
        <div>
          <dt>Average heart rate</dt>
          <dd>{metrics.heartRate}</dd>
        </div>
      </dl>
      <p className={styles.note}>
        Missing readings are unavailable, never estimated. Pace basis:{' '}
        {result.paceBasis.replaceAll('_', ' ')}.
      </p>
      {!!result.quality.length && (
        <p className={styles.note}>
          Data notes: {result.quality.map((note) => note.replaceAll('_', ' ')).join('; ')}.
        </p>
      )}
      {!!result.splits.length && (
        <details>
          <summary>Recorded splits ({result.splits.length})</summary>
          <ul>
            {result.splits.map((split) => (
              <li key={split.index}>
                Split {split.index + 1}:{' '}
                {split.distanceMeters === null
                  ? 'Distance unavailable'
                  : `${Math.round(split.distanceMeters)} m`}{' '}
                ·{' '}
                {split.durationSeconds === null
                  ? 'Duration unavailable'
                  : formatDuration(split.durationSeconds)}{' '}
                ·{' '}
                {split.averageHrBpm === null
                  ? 'Heart rate unavailable'
                  : `${split.averageHrBpm} bpm`}{' '}
                · {split.source}
              </li>
            ))}
          </ul>
        </details>
      )}
      <ButtonLink href={`/training/${result.activityId}`} variant="secondary">
        Review recorded Activity
      </ButtonLink>
    </>
  )
}

function FeedbackForm({
  data,
  result,
  initial,
  onSave,
  onChanged,
}: {
  data: PlanAssessmentView
  result: ObservedAssessment
  initial: WorkoutFeedback | null
  onSave: AssessmentActions['onSave']
  onChanged?: () => void
}) {
  const [effort, setEffort] = useState<WorkoutFeedback['effort']>(initial?.effort ?? null)
  const [discomfort, setDiscomfort] = useState<boolean | null>(initial?.discomfort ?? null)
  const [stoppedEarly, setStoppedEarly] = useState<boolean | null>(initial?.stoppedEarly ?? null)
  const [pending, setPending] = useState(false)
  const notify = useToast()
  const choice = (value: boolean | null) => (value === null ? 'unknown' : value ? 'yes' : 'no')
  const bool = (value: string) => (value === 'unknown' ? null : value === 'yes')
  const options = [
    { value: 'unknown', label: 'Prefer not to answer' },
    { value: 'no', label: 'No' },
    { value: 'yes', label: 'Yes' },
  ]
  async function save(clear = false) {
    if (pending || !data.active) return
    setPending(true)
    try {
      const response = await onSave({
        planId: data.planId,
        expectedRevisionId: data.revisionId,
        workoutId: result.workoutId,
        activityId: result.activityId,
        feedback: clear ? null : { effort, discomfort, stoppedEarly },
      })
      if (!response.success) {
        notify('error', response.error)
        return
      }
      if (clear) {
        setEffort(null)
        setDiscomfort(null)
        setStoppedEarly(null)
      }
      notify('success', clear ? 'Optional feedback removed.' : 'Optional feedback saved privately.')
      onChanged?.()
    } catch {
      notify('error', 'Feedback could not be saved. Please try again.')
    } finally {
      setPending(false)
    }
  }
  return (
    <fieldset className={styles.feedback} disabled={pending || !data.active}>
      <legend>Optional post-workout feedback</legend>
      <p>
        Share only what you choose. This is stored privately and excluded from ChatGPT unless you
        explicitly include it when exporting.
      </p>
      <Select
        id={`effort-${result.workoutId}`}
        label="How did it feel?"
        value={effort ?? 'unknown'}
        options={[
          { value: 'unknown', label: 'Prefer not to answer' },
          { value: 'easy', label: 'Easy' },
          { value: 'comfortable', label: 'Comfortable' },
          { value: 'hard', label: 'Hard' },
        ]}
        onChange={(value) => setEffort(value === 'unknown' ? null : value)}
      />
      <Select
        id={`discomfort-${result.workoutId}`}
        label="Pain or unusual discomfort?"
        value={choice(discomfort)}
        options={options}
        onChange={(value) => setDiscomfort(bool(value))}
      />
      <Select
        id={`stopped-${result.workoutId}`}
        label="Did you stop earlier than planned?"
        value={choice(stoppedEarly)}
        options={options}
        onChange={(value) => setStoppedEarly(bool(value))}
      />
      <div className={styles.actions}>
        <Button loading={pending} onClick={() => void save()}>
          Save optional feedback
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => void save(true)}>
          Remove feedback
        </Button>
      </div>
    </fieldset>
  )
}

export function PlanAssessmentCard({
  data,
  actions,
  onChanged,
  system = 'METRIC',
}: {
  data: PlanAssessmentView
  actions?: AssessmentActions
  onChanged?: () => void
  system?: MeasurementSystem
}) {
  const [keeping, setKeeping] = useState(false),
    notify = useToast()
  const result = data.result
  const concerningFeedback = [
    data.feedback,
    ...(data.followUps ?? []).map((item) => item.feedback),
  ].some((item) => item?.discomfort || item?.stoppedEarly)
  async function keep() {
    if (!actions || keeping || !data.active) return
    setKeeping(true)
    try {
      const response = await actions.onKeep({
        planId: data.planId,
        expectedRevisionId: data.revisionId,
        evidenceKey: data.refinement.evidenceKey,
      })
      if (!response.success) {
        notify('error', response.error)
        return
      }
      notify(
        'success',
        'Current plan kept. Further refinement waits for additional recorded sessions.',
      )
      onChanged?.()
    } catch {
      notify('error', 'This choice could not be saved. Reload before retrying.')
    } finally {
      setKeeping(false)
    }
  }
  return (
    <Card
      as="section"
      id="initial-assessment"
      className={styles.card}
      aria-labelledby="assessment-title"
    >
      <SectionHeading
        icon={Activity}
        title={
          data.status === 'completed'
            ? 'Assessment completed'
            : data.status === 'skipped'
              ? 'Conservative plan review'
              : 'Initial Assessment'
        }
        id="assessment-title"
        iconVariant="plain"
      />
      {!data.active && <Badge>Read-only saved plan</Badge>}
      {data.status === 'planned' && (
        <p>
          This is a controlled easy run-walk, not an all-out fitness test. Publish explicitly,
          complete it at easy effort, then use Sync now and match the recorded Activity.
        </p>
      )}
      {data.status === 'awaiting_match' && (
        <p>
          A usable Garmin result is not linked yet. Sync manually and check Activity matching; a
          manual completion marker is not an observed result.
        </p>
      )}
      {data.status === 'incomplete' && (
        <p>
          Some result data is missing, inconsistent or suggests an early stop. Check the recorded
          Activity and sync again manually if details are incomplete. Continue conservatively.
        </p>
      )}
      {data.status === 'skipped' && (
        <p>
          The initial assessment was skipped. Continue conservatively; refinement can use several
          subsequent matched workouts.
        </p>
      )}
      {result && <RecordedMetrics result={result} system={system} />}
      {data.active && result && actions && (
        <FeedbackForm
          key={result.activityId}
          data={data}
          result={result}
          initial={data.feedback}
          onSave={actions.onSave}
          onChanged={onChanged}
        />
      )}
      {!data.active && data.feedback && (
        <p>
          Saved feedback: {data.feedback.effort ?? 'Effort not shared'}; discomfort{' '}
          {data.feedback.discomfort === null
            ? 'not shared'
            : data.feedback.discomfort
              ? 'reported'
              : 'not reported'}
          ; stopped early{' '}
          {data.feedback.stoppedEarly === null
            ? 'not shared'
            : data.feedback.stoppedEarly
              ? 'reported'
              : 'not reported'}
          .
        </p>
      )}
      {!!data.followUps?.length && (
        <details>
          <summary>Recent follow-up sessions ({data.followUps.length})</summary>
          <div className={styles.followUps}>
            {data.followUps.map((item) => (
              <article key={item.result.activityId}>
                <RecordedMetrics result={item.result} system={system} />
                {data.active && actions && (
                  <FeedbackForm
                    data={data}
                    result={item.result}
                    initial={item.feedback}
                    onSave={actions.onSave}
                    onChanged={onChanged}
                  />
                )}
              </article>
            ))}
          </div>
        </details>
      )}
      {data.refinement.caution && (
        <p className={styles.caution}>
          Keep adjustments conservative while evidence is limited or feedback suggests difficulty.
          {concerningFeedback &&
            ' Stop if uncomfortable and seek medical advice for concerning symptoms. This feedback does not establish a diagnosis.'}
        </p>
      )}
      {data.active && data.refinement.available ? (
        <div className={styles.refinement}>
          <SectionHeading
            icon={SlidersHorizontal}
            title="Plan refinement available"
            level={3}
            iconVariant="plain"
          />
          <p>
            {data.refinement.stage === 'assessment'
              ? 'Review the first assessment with low confidence. One easy result cannot justify a rapid increase or exact personal zones.'
              : 'Additional matched workouts support a moderate-confidence review of near-term workload.'}{' '}
            Keeping the current plan is valid.
          </p>
          <div className={styles.actions}>
            <ButtonLink href={`/training/plan/refresh?planId=${data.planId}`}>
              Update plan
            </ButtonLink>
            {actions && (
              <Button variant="secondary" loading={keeping} onClick={() => void keep()}>
                Keep current plan
              </Button>
            )}
          </div>
          <p className={styles.note}>
            Update exports stored context for manual ChatGPT review. Saving creates a new version of
            this plan; publishing to Intervals.icu remains a separate explicit action.
          </p>
        </div>
      ) : (
        data.active && (
          <p className={styles.note}>
            Further refinement waits for enough new, reliable matched workouts; resyncing the same
            sessions does not add evidence.
          </p>
        )
      )}
      {data.active &&
        (data.status === 'planned' ||
          data.status === 'awaiting_match' ||
          data.status === 'incomplete') && (
          <div className={styles.actions}>
            <ButtonLink href="/" variant="secondary">
              Open Dashboard to sync
            </ButtonLink>
            <ButtonLink href="/training" variant="secondary">
              Match Activity in History
            </ButtonLink>
          </div>
        )}
    </Card>
  )
}
