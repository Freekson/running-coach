'use client'

import { useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { DateField } from '@/components/ui/DateField'
import { useToast } from '@/components/ui/Toast'
import { localDateSchema } from '@/lib/goals'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import { Dialog } from '@/components/ui/Dialog'
import { EmptyState } from '@/components/ui/States'
import {
  type CalendarWorkout,
  type RescheduleResult,
  type SkipWorkoutResult,
  type TrainingCalendarData,
} from '@/lib/training-calendar'
import { ScheduleCalendar, type CalendarNavigation } from '@/components/training/TrainingCalendar'
import styles from './calendar.module.scss'

type MoveInput = {
  planId: string
  expectedRevisionId: string
  workoutId: string
  scheduledDate: string
  timezone: string
  browserTimezone?: string
}
export type TrainingCalendarProps = {
  data: TrainingCalendarData
  onNavigate: (value: CalendarNavigation) => void
  refreshing?: boolean
  onReschedule?: (input: MoveInput) => Promise<RescheduleResult>
  onSkip?: (
    input: Pick<MoveInput, 'planId' | 'expectedRevisionId' | 'workoutId'>,
  ) => Promise<SkipWorkoutResult>
  onReload?: () => void
}

export function TrainingCalendar({
  data,
  onNavigate,
  refreshing = false,
  onReschedule,
  onSkip,
  onReload,
}: TrainingCalendarProps) {
  const toast = useToast()
  const locale = useBrowserLocale()
  const [editing, setEditing] = useState<CalendarWorkout | null>(null)
  const [date, setDate] = useState('')
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<RescheduleResult | null>(null)
  const [skipping, setSkipping] = useState<CalendarWorkout | null>(null)
  const [skipPending, setSkipPending] = useState(false)
  const [skipResult, setSkipResult] = useState<SkipWorkoutResult | null>(null)
  const assessments = data.days.flatMap((day) =>
    day.workouts.filter(
      (workout) => workout.source === 'GOAL_ASSESSMENT' && workout.assessmentPlanningActive,
    ),
  )
  const hasAssessment = !!data.assessmentStatus || assessments.length > 0
  const assessmentRecorded =
    data.assessmentStatus === 'recorded' ||
    (!data.assessmentStatus &&
      hasAssessment &&
      assessments.every((item) => item.status === 'completed'))
  async function skip() {
    if (
      !skipping ||
      !skipping.planId ||
      !skipping.revisionId ||
      !onSkip ||
      skipPending ||
      refreshing
    )
      return
    setSkipPending(true)
    setSkipResult(null)
    try {
      const next = await onSkip({
        planId: skipping.planId,
        expectedRevisionId: skipping.revisionId,
        workoutId: skipping.id,
      })
      if (next.success) {
        setSkipping(null)
        toast(
          next.providerCancellationRequired ? 'warning' : 'success',
          next.providerCancellationRequired
            ? 'Workout skipped. Review cancellation of its published copy in Intervals.icu.'
            : 'Workout skipped.',
          'calendar-skip',
        )
      } else if (['unavailable', 'unauthorized', 'missing'].includes(next.code)) {
        setSkipping(null)
        toast('error', next.error, 'calendar-skip')
      } else setSkipResult(next)
    } catch {
      setSkipping(null)
      toast('error', 'The workout could not be skipped. Please try again.', 'calendar-skip')
    } finally {
      setSkipPending(false)
    }
  }
  async function save() {
    if (
      !editing ||
      !editing.planId ||
      !editing.revisionId ||
      !onReschedule ||
      pending ||
      refreshing
    )
      return
    if (
      !localDateSchema.safeParse(date).success ||
      date < editing.minDate ||
      date < data.today ||
      date > editing.maxDate
    ) {
      setResult({
        success: false,
        code: 'invalid',
        error: `Choose today or a later date within ${formatLocalDate(editing.minDate, locale)} – ${formatLocalDate(editing.maxDate, locale)}.`,
      })
      return
    }
    setPending(true)
    setResult(null)
    try {
      const next = await onReschedule({
        planId: editing.planId,
        expectedRevisionId: editing.revisionId,
        workoutId: editing.id,
        scheduledDate: date,
        timezone: editing.timezone,
        browserTimezone: data.timezone,
      })
      setResult(next)
      if (next.success) {
        setEditing(null)
        toast('success', 'Session moved.', 'calendar-move')
      } else if (
        next.code === 'unavailable' ||
        next.code === 'unauthorized' ||
        next.code === 'missing'
      ) {
        setEditing(null)
        toast('error', next.error, 'calendar-move')
      }
    } catch {
      setEditing(null)
      toast('error', 'The session could not be moved. Please try again.', 'calendar-move')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className={styles.calendar} aria-busy={refreshing || undefined}>
      <header className={styles.header}>
        <div>
          <h1>Training calendar</h1>
          <p>Plan your training, one local day at a time.</p>
        </div>
      </header>
      {data.pausedPlanId && (
        <Card className={styles.pauseNotice}>
          <p>Plan paused</p>
          <ButtonLink
            href={`/training/plan/refresh?planId=${data.pausedPlanId}`}
            variant="secondary"
          >
            Resume plan
          </ButtonLink>
        </Card>
      )}
      {!data.hasPlan && (
        <Card>
          <EmptyState
            title={
              assessmentRecorded
                ? 'Assessment recorded'
                : hasAssessment
                  ? 'Assessment in progress'
                  : 'No active plan'
            }
            description={
              assessmentRecorded
                ? 'Your assessment is ready. Continue creating your training plan.'
                : hasAssessment
                  ? 'Complete and record your assessment to create your training plan.'
                  : 'Your saved activities still appear below. Create a training plan to see scheduled sessions and rest days.'
            }
            action={
              <ButtonLink href={hasAssessment ? '/plans' : '/goals'} variant="secondary">
                {hasAssessment ? 'View plans' : 'View goals'}
              </ButtonLink>
            }
          />
        </Card>
      )}
      <ScheduleCalendar
        date={data.date}
        view={data.view}
        today={data.today}
        pauses={data.pauses}
        busy={refreshing}
        onNavigate={onNavigate}
        days={data.days.map((day) => ({ ...day, sessions: day.workouts }))}
        renderSessionActions={(session, closeDetails) => {
          const workout = data.days.flatMap((day) => day.workouts).find((w) => w.id === session.id)
          if (!workout) return null
          const moveAllowed = workout.editable && !!onReschedule
          const skipAllowed = workout.editable && !!onSkip && !workout.providerRecoveryRequired
          const reviewNeeded =
            !workout.goalArchived &&
            ((workout.status === 'skipped' && workout.providerCancellationRequired) ||
              workout.providerRecoveryRequired)
          if (
            !moveAllowed &&
            !skipAllowed &&
            !reviewNeeded &&
            !workout.planOutcome &&
            !workout.purpose
          )
            return null
          return (
            <>
              {workout.purpose === 'INITIAL_ASSESSMENT' &&
                workout.source === 'GOAL_ASSESSMENT' &&
                workout.assessmentPlanningActive === false &&
                workout.activity && (
                  <ButtonLink variant="secondary" href={`/training/${workout.activity.id}`}>
                    View recorded activity
                  </ButtonLink>
                )}
              {workout.purpose === 'INITIAL_ASSESSMENT' &&
                !workout.goalArchived &&
                (workout.source !== 'GOAL_ASSESSMENT' ||
                  workout.assessmentPlanningActive !== false) && (
                  <ButtonLink
                    variant="secondary"
                    href={
                      workout.source === 'GOAL_ASSESSMENT'
                        ? `/training/assessment/${workout.id}`
                        : `/training/plan/${workout.planId}#initial-assessment`
                    }
                  >
                    Review assessment
                  </ButtonLink>
                )}
              {workout.planOutcome && (
                <p>
                  From a {workout.planOutcome.toLowerCase()} plan.{' '}
                  <ButtonLink variant="secondary" href={`/training/plan/${workout.planId}`}>
                    View plan history
                  </ButtonLink>
                </p>
              )}
              {moveAllowed && (
                <Button
                  variant="secondary"
                  disabled={refreshing || pending || skipPending}
                  aria-label={`Move ${workout.name}`}
                  onClick={() => {
                    closeDetails()
                    setEditing(workout)
                    setDate(workout.date)
                    setResult(null)
                  }}
                >
                  Move session
                </Button>
              )}
              {skipAllowed && (
                <Button
                  variant="secondary"
                  disabled={refreshing || pending || skipPending}
                  aria-label={`Skip ${workout.name}`}
                  onClick={() => {
                    closeDetails()
                    setSkipping(workout)
                    setSkipResult(null)
                  }}
                >
                  Skip workout
                </Button>
              )}
              {reviewNeeded && (
                <ButtonLink
                  variant="secondary"
                  href={
                    workout.source === 'GOAL_ASSESSMENT'
                      ? `/training/assessment/${workout.id}`
                      : `/training/plan/${workout.planId}`
                  }
                >
                  Review cancellation
                </ButtonLink>
              )}
            </>
          )
        }}
      />
      <Dialog
        open={!!skipping}
        title="Skip workout?"
        description={skipping?.name}
        pending={skipPending || refreshing}
        onClose={() => setSkipping(null)}
        actions={
          <>
            <Button
              variant="secondary"
              size="compact"
              disabled={skipPending || refreshing}
              onClick={() => setSkipping(null)}
            >
              Keep workout
            </Button>
            <Button
              size="compact"
              loading={skipPending}
              disabled={
                refreshing ||
                (!!skipResult && !skipResult.success && skipResult.code === 'conflict')
              }
              onClick={skip}
            >
              Skip workout
            </Button>
          </>
        }
      >
        <p>The workout stays in your plan history as Skipped.</p>
        {skipping?.providerCancellationRequired && (
          <p>
            Its published copy still needs a separate cancellation in Intervals.icu. After skipping,
            review and confirm that cancellation.
          </p>
        )}
        {skipResult && !skipResult.success && (
          <div role="alert">
            <p>{skipResult.error}</p>
            {skipResult.code === 'conflict' && onReload && (
              <Button
                variant="secondary"
                onClick={() => {
                  setSkipping(null)
                  onReload()
                }}
              >
                Reload calendar
              </Button>
            )}
          </div>
        )}
      </Dialog>
      <Dialog
        open={!!editing}
        title="Move session"
        description={editing?.name}
        pending={pending || refreshing}
        icon={<CalendarDays size={20} strokeWidth={2} aria-hidden="true" focusable="false" />}
        onClose={() => setEditing(null)}
        actions={
          <>
            <Button
              variant="secondary"
              disabled={pending || refreshing}
              onClick={() => setEditing(null)}
            >
              Cancel
            </Button>
            <Button
              disabled={
                !date ||
                refreshing ||
                (result !== null && !result.success && result.code === 'conflict')
              }
              loading={pending}
              onClick={save}
            >
              Save changes
            </Button>
          </>
        }
      >
        {editing && (
          <div className={styles.form}>
            <DateField
              id="session-date"
              label="New date"
              locale={locale}
              value={date}
              onChange={(value) => {
                setDate(value)
                setResult((current) =>
                  current && !current.success && current.code === 'conflict' ? current : null,
                )
              }}
              min={editing.minDate > data.today ? editing.minDate : data.today}
              max={editing.maxDate}
              disabled={pending || refreshing}
            />
            <p className={styles.caption}>
              Choose today or a later date within {formatLocalDate(editing.minDate, locale)} –{' '}
              {formatLocalDate(editing.maxDate, locale)}. To schedule beyond this window, update
              your training plan.
            </p>
            {result &&
              !result.success &&
              !['unavailable', 'unauthorized', 'missing'].includes(result.code) && (
                <div role="alert">
                  <p>{result.error}</p>
                  {result.code === 'conflict' && onReload && (
                    <Button
                      variant="secondary"
                      disabled={refreshing}
                      onClick={() => {
                        setEditing(null)
                        onReload()
                      }}
                    >
                      Reload calendar
                    </Button>
                  )}
                </div>
              )}
          </div>
        )}
      </Dialog>
    </div>
  )
}
