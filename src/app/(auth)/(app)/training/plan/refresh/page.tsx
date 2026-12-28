import { getMeasurementSystem } from '@/server/athlete/profile'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import { getOwnerContext } from '@/server/authorization/ownership'
import { listGoals } from '@/server/goals/goals'
import { readGoalFeasibilityContext } from '@/server/goals/feasibility'
import { listApprovedPlans } from '@/server/plans/refresh'
import { readPausedPlanDraft, readPlanDraftResume } from '@/server/plans/exchange/resume'
import { AccountUnavailable } from '../../../account-unavailable'
import { getAppUser } from '../../../access'
import { AppShell } from '../../../app-shell'
import { PlanWizardRoute } from '../new/plan-wizard-route'
import { UpdatePlanSelection } from './update-plan-selection'
import { DraftUnavailable } from '../new/draft-unavailable'
import { Card } from '@/components/ui/Card'
import { ButtonLink } from '@/components/ui/Button'
import styles from '../plan-detail.module.scss'

export default async function RefreshPlanPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const browserTimezone = await getBrowserTimezone()
  const [plans, goals, measurement, feasibility] = await Promise.allSettled([
    listApprovedPlans(owner),
    listGoals(owner),
    getMeasurementSystem(owner),
    readGoalFeasibilityContext(owner, undefined, { browserTimezone }),
  ])
  const query = await searchParams
  const planId = query.planId
  const selected =
    plans.status === 'fulfilled' ? plans.value.find((plan) => plan.id === planId) : undefined
  const selectedGoal =
    goals.status === 'fulfilled'
      ? goals.value.find((goal) => goal.id === selected?.goalId && !goal.archived)
      : undefined
  const [resume] = await Promise.allSettled([
    selected?.pauseCleanupPending
      ? Promise.resolve(undefined)
      : query.draftId !== undefined
        ? readPlanDraftResume(owner, { draftId: query.draftId, goalId: selected?.goalId, planId })
        : selected?.paused
          ? readPausedPlanDraft(owner, selected)
          : Promise.resolve(undefined),
  ])
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      {selected?.pauseCleanupPending ? (
        <main className={styles.screen}>
          <h1>Resume training plan</h1>
          <Card className={styles.card}>
            <p>
              Confirm removal of the previous workouts from Intervals.icu before resuming this plan.
            </p>
            <ButtonLink href="/plans">Back to Plans</ButtonLink>
          </Card>
        </main>
      ) : resume.status === 'rejected' ? (
        <DraftUnavailable
          ownerId={user.id}
          draftId={typeof query.draftId === 'string' ? query.draftId : undefined}
          goalId={selected?.goalId ?? undefined}
          planId={typeof planId === 'string' ? planId : undefined}
        />
      ) : selected && (selectedGoal || selected.goalId === null) ? (
        <PlanWizardRoute
          ownerId={user.id}
          goals={selectedGoal ? [selectedGoal] : []}
          initialPurpose={selected.goalId === null ? 'RUNNING_FITNESS' : undefined}
          refresh={selected}
          resume={resume.value}
          feasibilityContext={feasibility.status === 'fulfilled' ? feasibility.value : undefined}
        />
      ) : (
        <UpdatePlanSelection
          plans={
            plans.status === 'fulfilled' && goals.status === 'fulfilled' ? plans.value : undefined
          }
          unavailable={Boolean(planId)}
        />
      )}
    </AppShell>
  )
}
