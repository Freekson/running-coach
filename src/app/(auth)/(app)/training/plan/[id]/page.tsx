import { BackLink } from '@/components/ui/BackLink'
import { z } from 'zod'
import { Card } from '@/components/ui/Card'
import { planContentSchema } from '@/schemas/plan-content.v1'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { getOwnerContext } from '@/server/authorization/ownership'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getTrainingPlan, getPlanRevision, listPlanRevisions } from '@/server/plans/revisions'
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

async function load(
  owner: ReturnType<typeof getOwnerContext>,
  id: string,
  revisionId: unknown,
): Promise<PlanHistoryData> {
  const plan = await getTrainingPlan(owner, id)
  const revisions = await listPlanRevisions(owner, id)
  if (revisionId !== undefined && typeof revisionId !== 'string')
    throw new Error('Invalid version selection')
  const selectedId = revisionId ?? plan.currentRevisionId
  if (!selectedId) throw new Error('Saved version unavailable')
  const revision = await getPlanRevision(owner, id, selectedId)
  const snapshot = planSnapshotSchema.parse(revision.snapshot)
  const goal = z.object({ name: z.string() }).safeParse(snapshot.goal)
  const workouts = revision.workouts.map((workout) => ({
    workoutId: workout.workoutId,
    scheduledDate: workout.scheduledDate.toISOString().slice(0, 10),
    timezone: workout.timezone,
    cancelled: workout.cancelled,
    skipped: snapshot.skippedWorkoutIds?.includes(workout.workoutId) ?? false,
    definition: planContentSchema.shape.workouts.element.shape.definition.parse(workout.definition),
  }))
  return {
    planId: plan.id,
    currentRevisionId: plan.currentRevisionId,
    canUpdate: plan.status === 'ACTIVE' && !plan.goal.archived,
    outcome:
      plan.status === 'COMPLETED'
        ? 'Completed'
        : plan.status === 'CANCELED'
          ? 'Canceled'
          : undefined,
    versions: revisions.map((version) => ({ id: version.id, number: version.revisionNumber })),
    revision: {
      id: revision.id,
      number: revision.revisionNumber,
      approvedAt: revision.approvedAt.toISOString(),
      goalName: goal.success ? goal.data.name : 'Training plan',
      macroPlan: snapshot.macroPlan,
      detailWindow: snapshot.detailWindow,
      constraints: snapshot.constraints,
      workouts,
      today: calendarToday(snapshot.constraints.timezone),
      hasAssessment: !!snapshot.initialAssessment,
      downloadJson: JSON.stringify(
        {
          revisionId: revision.id,
          revisionNumber: revision.revisionNumber,
          ...snapshot,
          workouts: revision.workouts.map((workout) => ({
            workoutId: workout.workoutId,
            scheduledDate: workout.scheduledDate.toISOString().slice(0, 10),
            timezone: workout.timezone,
            definition: workout.definition,
            cancelled: workout.cancelled,
          })),
        },
        null,
        2,
      ),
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
  const assessmentResult = data?.revision.hasAssessment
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
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      {data ? (
        <PlanHistoryRoute
          data={data}
          assessment={assessment}
          publication={
            data.canUpdate && data.revision.id === data.currentRevisionId ? (
              <RevisionPublicationRoute planId={data.planId} revisionId={data.revision.id} />
            ) : undefined
          }
        />
      ) : (
        <main className={styles.screen}>
          <h1>Plan history</h1>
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
