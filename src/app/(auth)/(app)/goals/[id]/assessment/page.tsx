import { notFound, redirect } from 'next/navigation'
import { Button, ButtonLink } from '@/components/ui/Button'
import { BackLink } from '@/components/ui/BackLink'
import { Card } from '@/components/ui/Card'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { Activity, ExternalLink, Upload } from 'lucide-react'
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { getGoal } from '@/server/goals/goals'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { readGoalFeasibilityContext } from '@/server/goals/feasibility'
import { evaluateGoalFeasibility } from '@/lib/goal-feasibility'
import { goalTypeSchema } from '@/lib/goals'
import { getPrePlanAssessment } from '@/server/plans/assessment/preplan'
import { listPrePlanAssessmentActivities } from '@/server/plans/assessment/preplan'
import { findInitialDraftForGoal } from '@/server/plans/exchange/resume'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { estimateWorkout } from '@/lib/workout-estimate'
import { getAppUser } from '../../../access'
import { AccountUnavailable } from '../../../account-unavailable'
import {
  matchAssessmentAction,
  skipAndCreatePlanAction,
  startAssessmentAction,
  updateAssessmentSettingsAction,
} from './actions'
import { AssessmentPublication } from './assessment-publication'
import { AssessmentScheduleProvider } from './assessment-schedule'
import { AssessmentSettings, AssessmentStart } from './assessment-start'
import { previewPrePlanAssessmentPublication } from '@/server/plans/publication'
import { getProviderConnectionStatus } from '@/server/provider/vault'
import { RescheduleAssessment } from './reschedule-assessment'
import { calendarToday } from '@/lib/training-calendar'
import { formatActivityMetrics } from '@/lib/activity-history'
import styles from './assessment.module.scss'

export default async function GoalAssessmentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  let goal
  try {
    goal = await getGoal(owner, id)
  } catch (error) {
    if (error instanceof OwnedResourceNotFoundError) notFound()
    throw error
  }
  if (goal.archived) notFound()
  const [assessment, context] = await Promise.all([
    getPrePlanAssessment(owner, goal.id),
    readGoalFeasibilityContext(owner, undefined, {
      goalId: goal.id,
      browserTimezone: await getBrowserTimezone(),
    }),
  ])
  const needsActivityRecovery = assessment?.status === 'READY_TO_PLAN' && !assessment.result
  const needsRecordedReview = assessment?.status === 'RECORDED'
  const activities =
    assessment &&
    (['PENDING', 'NO_DATA', 'RECORDED'].includes(assessment.status) || needsActivityRecovery)
      ? await listPrePlanAssessmentActivities(owner, assessment.id)
      : []
  if (assessment?.status === 'PLAN_CREATED' && assessment.plan)
    redirect(`/training/plan/${assessment.plan.id}`)
  const measurementSystem = await getMeasurementSystem(owner)
  if (
    !assessment &&
    evaluateGoalFeasibility(
      {
        type: goalTypeSchema.parse(goal.type),
        distanceMeters: goal.distanceMeters,
        targetTimeSeconds: goal.targetTimeSeconds,
        targetCount: goal.targetCount,
        measurementWindow: goal.measurementWindow,
      },
      context,
    ).assessmentRecommendation !== 'optional_easy_session'
  )
    redirect(`/training/plan/new?goalId=${goal.id}`)
  const query = (await searchParams) ?? {}
  const requestedDraft = typeof query.draftId === 'string' ? query.draftId : undefined
  const draftId =
    requestedDraft ??
    (assessment?.status === 'READY_TO_PLAN' && !needsActivityRecovery
      ? ((await findInitialDraftForGoal(owner, goal.id)) ?? undefined)
      : undefined)
  const draftQuery = draftId ? `&draftId=${encodeURIComponent(draftId)}` : ''
  const differentDraft = Boolean(
    draftId &&
    assessment &&
    assessment.setup?.draftId !== draftId &&
    ['PENDING', 'NO_DATA'].includes(assessment.status),
  )
  const draftLimitConflict = assessment?.draftLimitConflict ?? false
  const definition = assessment ? workoutDefinitionSchema.parse(assessment.definition) : null
  const assessmentMinutes = definition
    ? Math.ceil(estimateWorkout(definition).durationSeconds.max / 60)
    : 20
  const date = assessment?.scheduledDate.toISOString().slice(0, 10)
  const today = assessment ? calendarToday(assessment.timezone) : undefined
  const publicationContext =
    assessment && ['PENDING', 'NO_DATA'].includes(assessment.status)
      ? await Promise.allSettled([
          previewPrePlanAssessmentPublication(owner, { assessmentId: assessment.id }),
          getProviderConnectionStatus(owner, 'INTERVALS'),
        ])
      : undefined
  return (
    <main className={styles.screen}>
      <header className={styles.header}>
        <BackLink href={`/training/plan/new?goalId=${goal.id}&fromAssessment=1${draftQuery}`}>
          Back to plan setup
        </BackLink>
        <h1>{assessment ? 'Your easy assessment' : 'Start your easy assessment'}</h1>
        <p>
          {draftLimitConflict || differentDraft
            ? 'Review this assessment before continuing with your training plan.'
            : assessment
              ? `Try up to ${assessmentMinutes} minutes of comfortable running. Walk, slow down or stop whenever needed. There is no pass or fail.`
              : 'We have limited information about your current running level. An easy assessment will help shape your plan.'}
        </p>
      </header>
      <Card className={styles.card}>
        {(!assessment ||
          assessment.status === 'SKIPPED' ||
          (assessment.status === 'READY_TO_PLAN' && !needsActivityRecovery)) && (
          <SectionHeading
            icon={Activity}
            title={assessment ? 'Assessment details' : 'Your starting point'}
          />
        )}
        {assessment && definition ? (
          <>
            {(assessment.status === 'SKIPPED' ||
              (assessment.status === 'READY_TO_PLAN' && !needsActivityRecovery)) && (
              <div className={styles.workout}>
                <h3>{definition.name.replace(/^Optional easy\b/i, 'Easy')}</h3>
              </div>
            )}
            {differentDraft ? (
              <>
                <p role="alert">
                  This assessment belongs to a different draft. Return to that assessment to
                  reschedule or resolve its publication before continuing with this draft.
                </p>
                <ButtonLink href={`/goals/${goal.id}/assessment`} variant="secondary">
                  Open existing assessment
                </ButtonLink>
              </>
            ) : draftLimitConflict ? (
              <>
                <p role="alert">
                  The assessment is longer than the saved draft limit. Update it before following or
                  publishing the workout.
                </p>
                {date && today && date < today && (
                  <p>Save a new assessment date before updating the workout.</p>
                )}
                {query.error === 'start' && (
                  <p role="alert">
                    The assessment could not be updated. Save a current or future date and resolve
                    any publication check, then try again.
                  </p>
                )}
                <form action={startAssessmentAction}>
                  <input type="hidden" name="goalId" value={goal.id} />
                  <input type="hidden" name="draftId" value={assessment.setup?.draftId} />
                  <input
                    type="hidden"
                    name="continuousRunning"
                    value={assessment.continuousRunning ?? 'unsure'}
                  />
                  <input type="hidden" name="maxSessionMinutes" value="20" />
                  <Button type="submit" disabled={!!date && !!today && date < today}>
                    Update assessment
                  </Button>
                </form>
                <AssessmentScheduleProvider
                  key={assessment.id}
                  assessmentId={assessment.id}
                  goalId={goal.id}
                  scheduledDate={date!}
                  today={today!}
                >
                  {publicationContext?.[0].status === 'fulfilled' &&
                    publicationContext[0].value.changes.some((change) => change.recovery) && (
                      <AssessmentPublication
                        assessmentId={assessment.id}
                        initialPreview={publicationContext[0].value}
                      />
                    )}
                  <RescheduleAssessment assessmentId={assessment.id} goalId={goal.id} />
                </AssessmentScheduleProvider>
              </>
            ) : assessment.status === 'SKIPPED' ? (
              <>
                <p role="status">Start your assessment to prepare your training plan.</p>
                {query.error === 'cancel' && (
                  <>
                    <p role="alert">
                      The published workout cancellation needs another attempt before the assessment
                      can be restarted.
                    </p>
                    <form action={skipAndCreatePlanAction}>
                      <input type="hidden" name="goalId" value={goal.id} />
                      {draftId && <input type="hidden" name="draftId" value={draftId} />}
                      <Button type="submit" variant="secondary">
                        Retry cancellation
                      </Button>
                    </form>
                  </>
                )}
                {query.error === 'start' && (
                  <p role="alert">The assessment could not be started. Please try again.</p>
                )}
                <form action={startAssessmentAction}>
                  <input type="hidden" name="goalId" value={goal.id} />
                  {draftId && <input type="hidden" name="draftId" value={draftId} />}
                  <input type="hidden" name="continuousRunning" value="unsure" />
                  <input type="hidden" name="maxSessionMinutes" value="20" />
                  <Button type="submit">Start assessment</Button>
                </form>
              </>
            ) : assessment.status === 'READY_TO_PLAN' && !needsActivityRecovery ? (
              <>
                <p role="status">
                  {assessment.result
                    ? 'Assessment recorded. Your actual activity details are ready to use in planning.'
                    : 'Assessment recorded, but its activity details are unavailable or inconsistent. You can still create a conservative plan without those details.'}
                </p>
                {assessment.result &&
                  typeof assessment.result === 'object' &&
                  !Array.isArray(assessment.result) && (
                    <dl className={styles.results}>
                      {typeof assessment.result.durationSeconds === 'number' && (
                        <>
                          <dt>
                            {assessment.result.durationBasis === 'timer'
                              ? 'Timer duration'
                              : assessment.result.durationBasis === 'elapsed'
                                ? 'Elapsed duration'
                                : 'Recorded duration'}
                          </dt>
                          <dd>{Math.round(assessment.result.durationSeconds / 60)} min</dd>
                        </>
                      )}
                      {typeof assessment.result.elapsedDurationSeconds === 'number' &&
                        assessment.result.durationBasis === 'timer' && (
                          <>
                            <dt>Elapsed duration</dt>
                            <dd>{Math.round(assessment.result.elapsedDurationSeconds / 60)} min</dd>
                          </>
                        )}
                      {typeof assessment.result.movingDurationSeconds === 'number' && (
                        <>
                          <dt>Moving duration</dt>
                          <dd>{Math.round(assessment.result.movingDurationSeconds / 60)} min</dd>
                        </>
                      )}
                      {typeof assessment.result.distanceMeters === 'number' && (
                        <>
                          <dt>Recorded distance</dt>
                          <dd>
                            {measurementSystem === 'IMPERIAL'
                              ? `${(assessment.result.distanceMeters / 1609.344).toFixed(2)} mi`
                              : `${(assessment.result.distanceMeters / 1000).toFixed(2)} km`}
                          </dd>
                        </>
                      )}
                      {typeof assessment.result.paceSecondsPerKm === 'number' && (
                        <>
                          <dt>Recorded average pace</dt>
                          <dd>
                            {
                              formatActivityMetrics(
                                {
                                  sport: 'RUNNING',
                                  distanceMeters: null,
                                  timerMs: null,
                                  movingMs: null,
                                  elapsedMs: null,
                                  avgSpeedMps: 1000 / assessment.result.paceSecondsPerKm,
                                  avgHrBpm: null,
                                },
                                measurementSystem,
                              ).paceOrSpeed
                            }
                          </dd>
                        </>
                      )}
                      {typeof assessment.result.averageHrBpm === 'number' && (
                        <>
                          <dt>Average heart rate</dt>
                          <dd>{assessment.result.averageHrBpm} bpm</dd>
                        </>
                      )}
                      {assessment.result.durationSeconds == null && (
                        <>
                          <dt>Recorded duration</dt>
                          <dd>Not available</dd>
                        </>
                      )}
                      {assessment.result.distanceMeters == null && (
                        <>
                          <dt>Recorded distance</dt>
                          <dd>Not available</dd>
                        </>
                      )}
                    </dl>
                  )}
                <ButtonLink href={`/training/plan/new?goalId=${goal.id}${draftQuery}`}>
                  Create training plan
                </ButtonLink>
              </>
            ) : (
              <div className={styles.rows}>
                {!needsActivityRecovery && !needsRecordedReview && (
                  <AssessmentScheduleProvider
                    key={assessment.id}
                    assessmentId={assessment.id}
                    goalId={goal.id}
                    scheduledDate={date!}
                    today={today!}
                  >
                    <section className={styles.row} aria-labelledby="publication-heading">
                      <SectionHeading
                        id="publication-heading"
                        icon={Upload}
                        iconVariant="plain"
                        title="Publish to Intervals.icu"
                        className={styles.rowHeading}
                      />
                      <div className={styles.publication}>
                        <AssessmentPublication
                          assessmentId={assessment.id}
                          initialPreview={
                            publicationContext?.[0].status === 'fulfilled'
                              ? publicationContext[0].value
                              : undefined
                          }
                          disconnected={
                            publicationContext?.[1].status === 'fulfilled' &&
                            publicationContext[1].value.status === 'DISCONNECTED'
                          }
                        />
                      </div>
                    </section>
                    <RescheduleAssessment assessmentId={assessment.id} goalId={goal.id}>
                      {query.error === 'settings' && (
                        <p role="alert">
                          Save a new date if the assessment has passed; otherwise refresh and try
                          again.
                        </p>
                      )}
                      <AssessmentSettings
                        goalId={goal.id}
                        assessmentId={assessment.id}
                        draftId={draftId}
                        expectedUpdatedAt={assessment.updatedAt.toISOString()}
                        continuousRunning={assessment.continuousRunning}
                        maxSessionMinutes={assessmentMinutes}
                        datePassed={!!date && !!today && date < today}
                        onSave={updateAssessmentSettingsAction}
                      />
                    </RescheduleAssessment>
                    {query.error === 'reschedule' && (
                      <p role="alert">
                        The assessment could not be rescheduled. Choose today or a future date and
                        try again.
                      </p>
                    )}
                    {query.rescheduled === '1' && (
                      <p role="status">Assessment date saved. Review publication if needed.</p>
                    )}
                  </AssessmentScheduleProvider>
                )}
                <section className={styles.garmin} aria-labelledby="garmin-sync-heading">
                  <div className={styles.row}>
                    <SectionHeading
                      id="garmin-sync-heading"
                      icon={ExternalLink}
                      iconVariant="plain"
                      title="Garmin Sync"
                      className={styles.rowHeading}
                      subtitle={
                        activities.length
                          ? 'Choose your recorded run below, or sync for newer activities.'
                          : 'No unlinked runs available yet. Sync after the session to record it.'
                      }
                    />
                    <ButtonLink href="/dashboard" variant="secondary">
                      Open Garmin Sync
                    </ButtonLink>
                  </div>
                  {query.error === 'record' && (
                    <p role="alert">
                      This run could not be recorded. Sync Garmin and choose an available run to try
                      again.
                    </p>
                  )}
                  {(assessment.status === 'NO_DATA' ||
                    needsActivityRecovery ||
                    needsRecordedReview) && (
                    <p role="status">
                      {needsRecordedReview
                        ? 'Review and record your run to finish the assessment.'
                        : `No usable or consistent activity data was recorded. ${needsActivityRecovery ? 'Choose another recorded run.' : 'Choose another run or reschedule the assessment.'}`}
                    </p>
                  )}
                  {activities.length ? (
                    <form action={matchAssessmentAction} className={styles.form}>
                      <input type="hidden" name="assessmentId" value={assessment.id} />
                      <input type="hidden" name="goalId" value={goal.id} />
                      {draftId && <input type="hidden" name="draftId" value={draftId} />}
                      <label className="field-label" htmlFor="assessment-activity">
                        Choose the Garmin run you completed
                      </label>
                      <select
                        className="field"
                        id="assessment-activity"
                        name="activityId"
                        required
                        defaultValue=""
                      >
                        <option value="" disabled>
                          Select a recorded run
                        </option>
                        {activities.map((activity) => (
                          <option key={activity.id} value={activity.id}>
                            {activity.activityTitle ?? 'Running activity'} ·{' '}
                            {calendarToday(assessment.timezone, activity.startedAt)}
                            {activity.distanceMeters
                              ? ` · ${(activity.distanceMeters.toNumber() / (measurementSystem === 'IMPERIAL' ? 1609.344 : 1000)).toFixed(2)} ${measurementSystem === 'IMPERIAL' ? 'mi' : 'km'}`
                              : ''}
                          </option>
                        ))}
                      </select>
                      <label className="field-label" htmlFor="assessment-effort">
                        How did it feel? (optional)
                      </label>
                      <select
                        className="field"
                        id="assessment-effort"
                        name="effort"
                        defaultValue=""
                      >
                        <option value="">Not provided</option>
                        <option value="easy">Easy</option>
                        <option value="comfortable">Comfortable</option>
                        <option value="hard">Hard</option>
                      </select>
                      <label className="field-label" htmlFor="assessment-stopped">
                        Did you stop early? (optional)
                      </label>
                      <select
                        className="field"
                        id="assessment-stopped"
                        name="stoppedEarly"
                        defaultValue=""
                      >
                        <option value="">Not provided</option>
                        <option value="no">No</option>
                        <option value="yes">Yes</option>
                      </select>
                      <label className="field-label" htmlFor="assessment-discomfort">
                        Did you notice discomfort? (optional)
                      </label>
                      <select
                        className="field"
                        id="assessment-discomfort"
                        name="discomfort"
                        defaultValue=""
                      >
                        <option value="">Not provided</option>
                        <option value="no">No</option>
                        <option value="yes">Yes</option>
                      </select>
                      <Button type="submit">Record selected activity</Button>
                    </form>
                  ) : null}
                </section>
              </div>
            )}
          </>
        ) : (
          <AssessmentStart goalId={goal.id} draftId={draftId} onStart={startAssessmentAction} />
        )}
        {(!assessment ||
          ['PENDING', 'NO_DATA', 'RECORDED'].includes(assessment.status) ||
          needsActivityRecovery) && (
          <form action={skipAndCreatePlanAction}>
            <input type="hidden" name="goalId" value={goal.id} />
            {draftId && <input type="hidden" name="draftId" value={draftId} />}
            <Button type="submit" variant="secondary">
              Skip assessment and create plan
            </Button>
          </form>
        )}
      </Card>
    </main>
  )
}
