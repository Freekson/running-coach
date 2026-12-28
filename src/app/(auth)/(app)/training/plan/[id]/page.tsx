import { BackLink } from '@/components/ui/BackLink'
import { z } from 'zod'
import { Card } from '@/components/ui/Card'
import { planContentSchema } from '@/schemas/plan-content.v1'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { getOwnerContext } from '@/server/authorization/ownership'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getTrainingPlan, getPlanRevision } from '@/server/plans/revisions'
import { calendarToday } from '@/lib/training-calendar'
import { AccountUnavailable } from '../../../account-unavailable'
import { getAppUser } from '../../../access'
import { AppShell } from '../../../app-shell'
import { RevisionPublicationRoute } from '../revision-publication-route'
import { PlanHistoryRoute } from './plan-history-route'
import type { PlanHistoryData } from './plan-history-screen'
import styles from '../plan-detail.module.scss'
import { getPlanAssessment } from '@/server/plans/assessment/service'
import { PlanAssessmentRoute } from '../assessment/assessment-route'
import {
  previewRevisionPublication,
  readRevisionPublicationHistory,
} from '@/server/plans/publication'
import { publicationStatusLabel } from '@/lib/workout-publication'
import { pausePeriod } from '@/server/plans/pause-period'
import { getProviderConnectionStatus } from '@/server/provider/vault'
import { PlanLifecycleRoute } from '../../../plans/plan-lifecycle-route'
import { workoutCompletionAt } from '@/server/plans/completion'

async function load(
  owner: ReturnType<typeof getOwnerContext>,
  id: string,
  revisionId: unknown,
): Promise<PlanHistoryData> {
  const plan = await getTrainingPlan(owner, id)
  if (revisionId !== undefined && typeof revisionId !== 'string')
    throw new Error('Invalid version selection')
  const selectedId = revisionId ?? plan.currentRevisionId
  if (!selectedId) throw new Error('Saved version unavailable')
  const revision = await getPlanRevision(owner, id, selectedId)
  const snapshot = planSnapshotSchema.parse(revision.snapshot)
  const goal = z.object({ name: z.string() }).safeParse(snapshot.goal)
  const defaultName = goal.success
    ? goal.data.name
    : plan.purpose === 'RUNNING_FITNESS'
      ? 'Running fitness'
      : 'Training plan'
  const prePlanResult = z
    .object({
      durationSeconds: z.number().positive().nullable().optional(),
      elapsedDurationSeconds: z.number().positive().nullable().optional(),
      movingDurationSeconds: z.number().positive().nullable().optional(),
      distanceMeters: z.number().nonnegative().nullable().optional(),
      paceSecondsPerKm: z.number().positive().nullable().optional(),
      averageHrBpm: z.number().int().positive().max(300).nullable().optional(),
    })
    .safeParse(plan.goalAssessment?.result)
  const current = revision.id === plan.currentRevisionId
  const workouts = revision.workouts
    .filter((row) => !current || !row.workout.removedByPause)
    .map((workout) => ({
      workoutId: workout.workoutId,
      scheduledDate: workout.scheduledDate.toISOString().slice(0, 10),
      timezone: workout.timezone,
      cancelled: workout.cancelled,
      skipped: snapshot.skippedWorkoutIds?.includes(workout.workoutId) ?? false,
      completed: !!workoutCompletionAt(workout.workout),
      definition: planContentSchema.shape.workouts.element.shape.definition.parse(
        workout.definition,
      ),
    }))
  return {
    planId: plan.id,
    currentRevisionId: plan.currentRevisionId,
    name: plan.name ?? null,
    defaultName,
    canUpdate: plan.status === 'ACTIVE' && !plan.goal?.archived,
    paused: plan.status === 'PAUSED',
    canResume: plan.status === 'PAUSED' && !plan.goal?.archived,
    workoutRemovalPending:
      (plan.status === 'PAUSED' || plan.status === 'CANCELED') &&
      plan.remoteCleanupRequested &&
      !plan.remoteCleanupFinishedAt,
    pauses: current ? (plan.pauses ?? []).map((period) => pausePeriod(period)) : [],
    outcome:
      plan.status === 'COMPLETED'
        ? 'Completed'
        : plan.status === 'CANCELED'
          ? 'Canceled'
          : undefined,
    ...(plan.goalAssessment
      ? {
          prePlanAssessment: {
            scheduledDate: plan.goalAssessment.scheduledDate.toISOString().slice(0, 10),
            result: prePlanResult.success ? prePlanResult.data : null,
            effort: plan.goalAssessment.effort,
            discomfort: plan.goalAssessment.discomfort,
            stoppedEarly: plan.goalAssessment.stoppedEarly,
          },
        }
      : {}),
    revision: {
      id: revision.id,
      number: revision.revisionNumber,
      approvedAt: revision.approvedAt.toISOString(),
      goalName: plan.name ?? defaultName,
      ongoing: plan.purpose === 'RUNNING_FITNESS',
      macroPlan: snapshot.macroPlan,
      detailWindow: snapshot.detailWindow,
      constraints: snapshot.constraints,
      workouts,
      today: calendarToday(snapshot.constraints.timezone),
      hasAssessment: !!snapshot.initialAssessment || !!plan.goalAssessment,
    },
  }
}

export default async function PlanHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const { id } = await params
  const query = await searchParams
  const [result, measurement] = await Promise.allSettled([
    load(owner, id, query.revisionId),
    getMeasurementSystem(owner),
  ])
  const data = result.status === 'fulfilled' ? result.value : null
  const publicationContext =
    data?.canUpdate && data.revision.id === data.currentRevisionId
      ? await Promise.allSettled([
          previewRevisionPublication(owner, {
            planId: data.planId,
            expectedRevisionId: data.revision.id,
          }),
          getProviderConnectionStatus(owner, 'INTERVALS'),
        ])
      : undefined
  const publicationHistory =
    data && (!data.canUpdate || data.revision.id !== data.currentRevisionId)
      ? await readRevisionPublicationHistory(owner, {
          planId: data.planId,
          expectedRevisionId: data.revision.id,
        }).catch(() => null)
      : undefined
  const assessmentResult = data
    ? await getPlanAssessment(owner, data.planId, new Date(), data.revision.id).then(
        (view) => ({ view, failed: false }),
        () => ({ view: null, failed: true }),
      )
    : undefined
  const assessment = assessmentResult?.failed ? (
    <Card className={styles.card}>
      <p role="status">
        Assessment results could not be loaded. Reload this plan to retry; its saved versions are
        preserved.
      </p>
    </Card>
  ) : assessmentResult?.view ? (
    <PlanAssessmentRoute data={assessmentResult.view} />
  ) : undefined
  const prePlanAssessment =
    data?.prePlanAssessment && !assessmentResult?.view ? (
      <Card className={styles.card}>
        <h2>Pre-plan assessment</h2>
        <p>
          Recorded {data.prePlanAssessment.scheduledDate}; retained with this plan as low-confidence
          starting evidence.
        </p>
        {data.prePlanAssessment.result && (
          <dl>
            {typeof data.prePlanAssessment.result.durationSeconds === 'number' && (
              <>
                <dt>Recorded timer duration</dt>
                <dd>{Math.round(data.prePlanAssessment.result.durationSeconds / 60)} min</dd>
              </>
            )}
            {typeof data.prePlanAssessment.result.distanceMeters === 'number' && (
              <>
                <dt>Recorded distance</dt>
                <dd>{Math.round(data.prePlanAssessment.result.distanceMeters)} m</dd>
              </>
            )}
            {typeof data.prePlanAssessment.result.averageHrBpm === 'number' && (
              <>
                <dt>Recorded average heart rate</dt>
                <dd>{data.prePlanAssessment.result.averageHrBpm} bpm</dd>
              </>
            )}
          </dl>
        )}
        {(data.prePlanAssessment.effort ||
          data.prePlanAssessment.discomfort !== null ||
          data.prePlanAssessment.stoppedEarly !== null) && (
          <p>
            Athlete feedback: effort {data.prePlanAssessment.effort ?? 'not provided'}, discomfort{' '}
            {data.prePlanAssessment.discomfort === null
              ? 'not provided'
              : data.prePlanAssessment.discomfort
                ? 'reported'
                : 'not reported'}
            , stopped early{' '}
            {data.prePlanAssessment.stoppedEarly === null
              ? 'not provided'
              : data.prePlanAssessment.stoppedEarly
                ? 'yes'
                : 'no'}
            .
          </p>
        )}
      </Card>
    ) : null
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      {data ? (
        <PlanHistoryRoute
          data={data}
          lifecycle={
            data.revision.id === data.currentRevisionId ? (
              <PlanLifecycleRoute
                name={data.name ?? null}
                fallbackName={data.defaultName ?? data.revision.goalName}
                planId={data.planId}
                revisionId={data.revision.id}
                updateHref={
                  data.canUpdate && !data.outcome
                    ? `/training/plan/refresh?planId=${data.planId}`
                    : undefined
                }
                canPause={!data.paused && !data.outcome}
                canFinish={!data.outcome}
                cleanupPending={!!data.workoutRemovalPending}
              />
            ) : undefined
          }
          assessment={
            prePlanAssessment ? (
              <>
                {assessment}
                {prePlanAssessment}
              </>
            ) : (
              assessment
            )
          }
          publication={
            data.canUpdate && data.revision.id === data.currentRevisionId ? (
              <RevisionPublicationRoute
                planId={data.planId}
                revisionId={data.revision.id}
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
            ) : undefined
          }
          publicationHistory={
            publicationHistory === null ? (
              <p role="status">Publication outcomes could not be loaded.</p>
            ) : publicationHistory?.length ? (
              <details>
                <summary>Intervals.icu publication outcomes ({publicationHistory.length})</summary>
                <p>
                  Current saved outcomes for workouts in this version; they may reflect later
                  versions.
                </p>
                <ul>
                  {publicationHistory.map((entry) => (
                    <li key={entry.workoutId}>
                      {entry.scheduledDate} · {entry.name} —{' '}
                      {publicationStatusLabel(entry.status, entry.operation)}
                    </li>
                  ))}
                </ul>
              </details>
            ) : undefined
          }
        />
      ) : (
        <main className={styles.screen}>
          <h1>Training plan</h1>
          <Card className={styles.card}>
            <p role="alert">This plan or version is unavailable. Choose one of your saved plans.</p>
            <div className={styles.actions}>
              <BackLink href="/plans">Back to Plans</BackLink>
            </div>
          </Card>
        </main>
      )}
    </AppShell>
  )
}
