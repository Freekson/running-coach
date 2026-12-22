import { notFound, redirect } from 'next/navigation'
import { Button, ButtonLink } from '@/components/ui/Button'
import { BackLink } from '@/components/ui/BackLink'
import { Card } from '@/components/ui/Card'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { Activity, RefreshCw, Upload } from 'lucide-react'
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { getGoal } from '@/server/goals/goals'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { readGoalFeasibilityContext } from '@/server/goals/feasibility'
import { evaluateGoalFeasibility } from '@/lib/goal-feasibility'
import { goalTypeSchema } from '@/lib/goals'
import {
  getPrePlanAssessment,
  type getPrePlanAssessmentById,
} from '@/server/plans/assessment/preplan'
import { listPrePlanAssessmentActivities } from '@/server/plans/assessment/preplan'
import { findInitialDraftForGoal } from '@/server/plans/exchange/resume'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { estimateWorkout } from '@/lib/workout-estimate'
import { getAppUser } from '../../../access'
import { AccountUnavailable } from '../../../account-unavailable'
import { matchAssessmentAction, skipAndCreatePlanAction, startAssessmentAction } from './actions'
import { AssessmentPublication } from './assessment-publication'
import { AssessmentScheduleProvider } from './assessment-schedule'
import { AssessmentStart } from './assessment-start'
import { previewPrePlanAssessmentPublication } from '@/server/plans/publication'
import { getProviderConnectionStatus } from '@/server/provider/vault'
import { RescheduleAssessment } from './reschedule-assessment'
import { calendarToday } from '@/lib/training-calendar'
import { toastRedirectPath } from '@/components/ui/Toast/toast-redirect'
import { getGarminIncrementalSyncState } from '@/server/garmin/incremental-sync'
import { AssessmentGarminSync } from './assessment-garmin-sync'
import { AssessmentActivityForm } from './assessment-activity-form'
import styles from './assessment.module.scss'

export default async function GoalAssessmentPage({
  params,
  searchParams,
  selectedAssessment,
  measurementSystem: initialMeasurementSystem,
}: {
  params: Promise<{ id: string | null }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
  selectedAssessment?: Awaited<ReturnType<typeof getPrePlanAssessmentById>>
  measurementSystem?: Awaited<ReturnType<typeof getMeasurementSystem>>
}) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const { id } = await params
  if (id && !/^[0-9a-f-]{36}$/i.test(id)) notFound()
  let goal = null
  try {
    if (id) goal = await getGoal(owner, id)
  } catch (error) {
    if (error instanceof OwnedResourceNotFoundError) notFound()
    throw error
  }
  if (goal?.archived || (!goal && !selectedAssessment)) notFound()
  const [assessment, context] = await Promise.all([
    selectedAssessment === undefined
      ? goal
        ? getPrePlanAssessment(owner, goal.id)
        : Promise.resolve(null)
      : Promise.resolve(selectedAssessment),
    readGoalFeasibilityContext(owner, undefined, {
      ...(goal ? { goalId: goal.id } : {}),
      browserTimezone: await getBrowserTimezone(),
    }),
  ])
  const needsActivityRecovery = assessment?.status === 'READY_TO_PLAN' && !assessment.result
  const needsRecordedReview = assessment?.status === 'RECORDED'
  const needsActivitySelection =
    !!assessment &&
    (['PENDING', 'NO_DATA', 'RECORDED'].includes(assessment.status) || needsActivityRecovery)
  const [activities, garminSync] = await Promise.all([
    assessment && needsActivitySelection
      ? listPrePlanAssessmentActivities(owner, assessment.id)
      : Promise.resolve([]),
    needsActivitySelection
      ? getGarminIncrementalSyncState(owner).catch(() => null)
      : Promise.resolve(null),
  ])
  if (assessment?.status === 'PLAN_CREATED' && assessment.plan)
    redirect(`/training/plan/${assessment.plan.id}`)
  const measurementSystem = initialMeasurementSystem ?? (await getMeasurementSystem(owner))
  if (
    !assessment &&
    goal &&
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
    assessment?.setup?.draftId ??
    (goal && assessment?.status === 'READY_TO_PLAN' && !needsActivityRecovery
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
  if (assessment?.status === 'READY_TO_PLAN' && !needsActivityRecovery && !draftLimitConflict) {
    const planPath = `/training/plan/new?${goal ? `goalId=${goal.id}` : 'purpose=RUNNING_FITNESS'}&fromAssessment=1${draftQuery}`
    redirect(query.recorded === '1' ? toastRedirectPath(planPath, 'assessment-recorded') : planPath)
  }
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
        <BackLink
          href={`/training/plan/new?${goal ? `goalId=${goal.id}` : 'purpose=RUNNING_FITNESS'}&fromAssessment=1${draftQuery}`}
        >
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
        {(!assessment || assessment.status === 'SKIPPED') && (
          <SectionHeading
            icon={Activity}
            title={assessment ? 'Assessment details' : 'Your starting point'}
          />
        )}
        {assessment && definition ? (
          <>
            {assessment.status === 'SKIPPED' && (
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
                <ButtonLink href={`/training/assessment/${assessment.id}`} variant="secondary">
                  Open existing assessment
                </ButtonLink>
              </>
            ) : draftLimitConflict ? (
              <>
                <p role="alert">
                  The assessment is longer than the saved draft limit. Increase the session limit in
                  plan setup to at least 20 minutes.
                </p>
                <AssessmentScheduleProvider
                  key={assessment.id}
                  assessmentId={assessment.id}
                  goalId={goal?.id ?? null}
                  scheduledDate={date!}
                  today={today!}
                >
                  <RescheduleAssessment assessmentId={assessment.id} goalId={goal?.id ?? null} />
                  {publicationContext?.[0].status === 'fulfilled' &&
                    publicationContext[0].value.changes.some((change) => change.recovery) && (
                      <AssessmentPublication
                        assessmentId={assessment.id}
                        initialPreview={publicationContext[0].value}
                      />
                    )}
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
                      {goal && <input type="hidden" name="goalId" value={goal.id} />}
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
                {query.error === 'duration' && (
                  <p role="alert">
                    Set the maximum session duration to at least 20 minutes in plan setup, or skip
                    the assessment.
                  </p>
                )}
                <form action={startAssessmentAction}>
                  {goal && <input type="hidden" name="goalId" value={goal.id} />}
                  {draftId && <input type="hidden" name="draftId" value={draftId} />}
                  <Button type="submit">Start assessment</Button>
                </form>
              </>
            ) : (
              <div className={styles.rows}>
                {!needsActivityRecovery && !needsRecordedReview && (
                  <AssessmentScheduleProvider
                    key={assessment.id}
                    assessmentId={assessment.id}
                    goalId={goal?.id ?? null}
                    scheduledDate={date!}
                    today={today!}
                  >
                    <RescheduleAssessment assessmentId={assessment.id} goalId={goal?.id ?? null} />
                    {query.error === 'reschedule' && (
                      <p role="alert">
                        The assessment could not be rescheduled. Choose today or a future date and
                        try again.
                      </p>
                    )}
                    {query.rescheduled === '1' && (
                      <p role="status">Assessment date saved. Review publication if needed.</p>
                    )}
                    <section className={styles.row} aria-labelledby="publication-heading">
                      <SectionHeading
                        id="publication-heading"
                        icon={Upload}
                        iconVariant="plain"
                        title="Publish to Intervals.icu"
                        subtitle="Send this workout to Intervals.icu for Garmin Connect, then sync your watch."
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
                  </AssessmentScheduleProvider>
                )}
                <section className={styles.garmin} aria-labelledby="garmin-sync-heading">
                  <div className={styles.row}>
                    <SectionHeading
                      id="garmin-sync-heading"
                      icon={RefreshCw}
                      iconVariant="plain"
                      title="Garmin Sync"
                      className={styles.rowHeading}
                      subtitle={
                        activities.length
                          ? 'Choose your recorded run below, or sync for newer activities.'
                          : 'No unlinked runs available yet. Sync after the session to record it.'
                      }
                    />
                    <AssessmentGarminSync
                      initial={garminSync}
                      hasActivities={activities.length > 0}
                    />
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
                    <AssessmentActivityForm
                      assessmentId={assessment.id}
                      goalId={goal?.id}
                      draftId={draftId ?? undefined}
                      onRecord={matchAssessmentAction}
                      activities={activities.map((activity) => ({
                        value: activity.id,
                        label: `${activity.activityTitle ?? 'Running activity'} · ${calendarToday(assessment.timezone, activity.startedAt)}${
                          activity.distanceMeters
                            ? ` · ${(activity.distanceMeters.toNumber() / (measurementSystem === 'IMPERIAL' ? 1609.344 : 1000)).toFixed(2)} ${measurementSystem === 'IMPERIAL' ? 'mi' : 'km'}`
                            : ''
                        }`,
                      }))}
                    />
                  ) : null}
                </section>
              </div>
            )}
          </>
        ) : (
          <>
            {query.error === 'duration' && (
              <p role="alert">
                Set the maximum session duration to at least 20 minutes in plan setup, or skip the
                assessment.
              </p>
            )}
            {query.error === 'start' && (
              <p role="alert">The assessment could not be started. Please try again.</p>
            )}
            {goal && (
              <AssessmentStart goalId={goal.id} draftId={draftId} onStart={startAssessmentAction} />
            )}
          </>
        )}
        {query.error === 'assessment-required' && (
          <p role="alert">Complete the assessment and record your run before creating a plan.</p>
        )}
        {!assessment && (
          <form action={skipAndCreatePlanAction}>
            {goal && <input type="hidden" name="goalId" value={goal.id} />}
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
