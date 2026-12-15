import { notFound, redirect } from 'next/navigation'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { getGoal } from '@/server/goals/goals'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { readGoalFeasibilityContext } from '@/server/goals/feasibility'
import { evaluateGoalFeasibility } from '@/lib/goal-feasibility'
import { goalTypeSchema } from '@/lib/goals'
import { getPrePlanAssessment } from '@/server/plans/assessment/preplan'
import { listPrePlanAssessmentActivities } from '@/server/plans/assessment/preplan'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { estimateWorkout } from '@/lib/workout-estimate'
import { getAppUser } from '../../../access'
import { AccountUnavailable } from '../../../account-unavailable'
import { AppShell } from '../../../app-shell'
import { matchAssessmentAction, skipAndCreatePlanAction, startAssessmentAction } from './actions'
import { AssessmentPublication } from './assessment-publication'
import { previewPrePlanAssessmentPublication } from '@/server/plans/publication'
import { getProviderConnectionStatus } from '@/server/provider/vault'
import { RescheduleAssessment } from './reschedule-assessment'
import { calendarToday } from '@/lib/training-calendar'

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
  const activities =
    assessment && ['PENDING', 'NO_DATA'].includes(assessment.status)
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
  const definition = assessment ? workoutDefinitionSchema.parse(assessment.definition) : null
  const assessmentMinutes = definition
    ? Math.ceil(estimateWorkout(definition).durationSeconds.max / 60)
    : 20
  const date = assessment?.scheduledDate.toISOString().slice(0, 10)
  const publicationContext =
    assessment && ['PENDING', 'NO_DATA'].includes(assessment.status)
      ? await Promise.allSettled([
          previewPrePlanAssessmentPublication(owner, { assessmentId: assessment.id }),
          getProviderConnectionStatus(owner, 'INTERVALS'),
        ])
      : undefined
  return (
    <AppShell user={user} measurementSystem={measurementSystem}>
      <main>
        <Card>
          <h1>{assessment ? 'Your easy assessment' : 'Start with an optional easy assessment'}</h1>
          <p>
            {assessment
              ? `Try up to ${assessmentMinutes} minutes of comfortable running. Walk, slow down or stop whenever needed. There is no pass or fail.`
              : 'We have limited information about your current running level. An easy session can help shape your plan, or you can skip it and create a conservative plan now.'}
          </p>
          {assessment && definition ? (
            <>
              <p>
                <strong>{definition.name}</strong> · {date} · up to{' '}
                {definition.steps.reduce((sum, step) => {
                  if (step.type === 'step' && step.termination.type === 'time')
                    return sum + step.termination.durationSeconds
                  if (step.type === 'repeat')
                    return (
                      sum +
                      step.count *
                        step.steps.reduce(
                          (subtotal, part) =>
                            subtotal +
                            (part.type === 'step' && part.termination.type === 'time'
                              ? part.termination.durationSeconds
                              : 0),
                          0,
                        )
                    )
                  return sum
                }, 0) / 60}{' '}
                minutes
              </p>
              {assessment.status === 'SKIPPED' ? (
                <>
                  <p role="status">Assessment skipped. Continue with a conservative plan.</p>
                  {query.error === 'cancel' && (
                    <p role="alert">
                      The published workout cancellation needs another attempt before plan setup can
                      continue.
                    </p>
                  )}
                  <form action={skipAndCreatePlanAction}>
                    <input type="hidden" name="goalId" value={goal.id} />
                    <Button type="submit">Continue to plan setup</Button>
                  </form>
                </>
              ) : assessment.status === 'READY_TO_PLAN' ? (
                <>
                  <p role="status">
                    Assessment recorded. Your actual activity details are ready to use in planning.
                  </p>
                  {assessment.result &&
                    typeof assessment.result === 'object' &&
                    !Array.isArray(assessment.result) && (
                      <dl>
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
                              <dd>
                                {Math.round(assessment.result.elapsedDurationSeconds / 60)} min
                              </dd>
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
                              {Math.floor(
                                (assessment.result.paceSecondsPerKm *
                                  (measurementSystem === 'IMPERIAL' ? 1.609344 : 1)) /
                                  60,
                              )}
                              :
                              {String(
                                Math.round(
                                  (assessment.result.paceSecondsPerKm *
                                    (measurementSystem === 'IMPERIAL' ? 1.609344 : 1)) %
                                    60,
                                ),
                              ).padStart(2, '0')}{' '}
                              /{measurementSystem === 'IMPERIAL' ? 'mi' : 'km'}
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
                  <ButtonLink href={`/training/plan/new?goalId=${goal.id}`}>
                    Create training plan
                  </ButtonLink>
                </>
              ) : (
                <>
                  <p>
                    Publish it to Intervals.icu when you are ready. Walk, slow down or stop whenever
                    needed; a partial effort is useful and is never a failure.
                  </p>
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
                  {assessment.status === 'NO_DATA' && (
                    <p role="status">
                      No usable activity data was recorded. Choose another run or reschedule.
                    </p>
                  )}
                  {query.error === 'reschedule' && (
                    <p role="alert">
                      The assessment could not be rescheduled. Choose today or a future date and try
                      again.
                    </p>
                  )}
                  {query.rescheduled === '1' && (
                    <p role="status">Assessment date saved. Review publication if needed.</p>
                  )}
                  <RescheduleAssessment
                    assessmentId={assessment.id}
                    goalId={goal.id}
                    scheduledDate={date ?? calendarToday(assessment.timezone)}
                    today={calendarToday(assessment.timezone)}
                  />
                  <p>
                    <ButtonLink href="/dashboard" variant="secondary">
                      Open Garmin Sync
                    </ButtonLink>
                  </p>
                  {activities.length ? (
                    <form action={matchAssessmentAction}>
                      <input type="hidden" name="assessmentId" value={assessment.id} />
                      <input type="hidden" name="goalId" value={goal.id} />
                      <label htmlFor="assessment-activity">
                        Choose the Garmin run you completed
                      </label>
                      <select id="assessment-activity" name="activityId" required defaultValue="">
                        <option value="" disabled>
                          Select a recorded run
                        </option>
                        {activities.map((activity) => (
                          <option key={activity.id} value={activity.id}>
                            {activity.activityTitle ?? 'Running activity'} ·{' '}
                            {activity.startedAt.toISOString().slice(0, 10)}
                            {activity.distanceMeters
                              ? ` · ${(activity.distanceMeters.toNumber() / 1000).toFixed(2)} km`
                              : ''}
                          </option>
                        ))}
                      </select>
                      <label htmlFor="assessment-effort">How did it feel? (optional)</label>
                      <select id="assessment-effort" name="effort" defaultValue="">
                        <option value="">Not provided</option>
                        <option value="easy">Easy</option>
                        <option value="comfortable">Comfortable</option>
                        <option value="hard">Hard</option>
                      </select>
                      <label htmlFor="assessment-stopped">Did you stop early? (optional)</label>
                      <select id="assessment-stopped" name="stoppedEarly" defaultValue="">
                        <option value="">Not provided</option>
                        <option value="no">No</option>
                        <option value="yes">Yes</option>
                      </select>
                      <label htmlFor="assessment-discomfort">
                        Did you notice discomfort? (optional)
                      </label>
                      <select id="assessment-discomfort" name="discomfort" defaultValue="">
                        <option value="">Not provided</option>
                        <option value="no">No</option>
                        <option value="yes">Yes</option>
                      </select>
                      <Button type="submit">Record selected activity</Button>
                    </form>
                  ) : (
                    <p>
                      No unlinked Garmin runs are available yet. Sync after the session, or skip and
                      create a conservative plan.
                    </p>
                  )}
                  <form action={skipAndCreatePlanAction}>
                    <input type="hidden" name="goalId" value={goal.id} />
                    <Button type="submit" variant="secondary">
                      Skip assessment and create plan
                    </Button>
                  </form>
                </>
              )}
            </>
          ) : (
            <>
              <form action={startAssessmentAction}>
                <input type="hidden" name="goalId" value={goal.id} />
                <label htmlFor="continuous-running">
                  Can you currently run continuously for about 20 minutes?
                </label>
                <select id="continuous-running" name="continuousRunning" defaultValue="unsure">
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                  <option value="unsure">Not sure</option>
                </select>
                <label htmlFor="assessment-time-cap">Maximum time for this session</label>
                <select id="assessment-time-cap" name="maxSessionMinutes" defaultValue="20">
                  <option value="5">5 minutes</option>
                  <option value="10">10 minutes</option>
                  <option value="15">15 minutes</option>
                  <option value="20">20 minutes</option>
                </select>
                <p>
                  <Button type="submit">Start with assessment</Button>
                </p>
              </form>
              <form action={skipAndCreatePlanAction}>
                <input type="hidden" name="goalId" value={goal.id} />
                <Button type="submit" variant="secondary">
                  Skip and create plan
                </Button>
              </form>
            </>
          )}
        </Card>
      </main>
    </AppShell>
  )
}
