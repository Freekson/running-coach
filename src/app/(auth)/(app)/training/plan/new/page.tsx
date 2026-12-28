import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import { getOwnerContext } from '@/server/authorization/ownership'
import { listGoals } from '@/server/goals/goals'
import { readGoalFeasibilityContext } from '@/server/goals/feasibility'
import { getActiveTrainingPlan, listApprovedPlans } from '@/server/plans/refresh'
import { readPlanDraftResume } from '@/server/plans/exchange/resume'
import { listPrePlanAssessmentStates } from '@/server/plans/assessment/preplan'
import { AccountUnavailable } from '../../../account-unavailable'
import { getAppUser } from '../../../access'
import { AppShell } from '../../../app-shell'
import { PlanWizardRoute } from './plan-wizard-route'
import { DraftUnavailable } from './draft-unavailable'

export default async function NewPlanPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
} = {}) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const browserTimezone = await getBrowserTimezone()
  const query = (await searchParams) ?? {}
  const [goals, measurement, feasibility, approved, resume, assessments, activePlan] =
    await Promise.allSettled([
      listGoals(owner),
      getMeasurementSystem(owner),
      readGoalFeasibilityContext(owner, undefined, { browserTimezone }),
      listApprovedPlans(owner),
      query.draftId === undefined
        ? Promise.resolve(undefined)
        : readPlanDraftResume(owner, {
            draftId: query.draftId,
            goalId: query.purpose === 'RUNNING_FITNESS' ? null : query.goalId,
            planId: null,
          }),
      listPrePlanAssessmentStates(owner),
      getActiveTrainingPlan(owner),
    ])
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      {activePlan.status === 'rejected' ? (
        <main>
          <Card>
            <h1>Plan status unavailable</h1>
            <p>Reload to check your active plan before continuing.</p>
            <ButtonLink href="/training/plan/new">Try again</ButtonLink>
          </Card>
        </main>
      ) : activePlan.value ? (
        <main>
          <Card>
            <h1>
              {activePlan.value.status === 'CANCELED'
                ? 'Finish canceling your plan'
                : activePlan.value.status === 'PAUSED'
                  ? 'Your current plan is paused'
                  : 'You already have an active plan'}
            </h1>
            <p>
              {activePlan.value.status === 'CANCELED'
                ? 'Retry removing its workouts before creating another plan.'
                : 'Finish your current plan before creating another one.'}
            </p>
            <ButtonLink href="/plans">View your plan</ButtonLink>
          </Card>
        </main>
      ) : resume.status === 'rejected' ? (
        <DraftUnavailable
          ownerId={user.id}
          draftId={typeof query.draftId === 'string' ? query.draftId : undefined}
          goalId={typeof query.goalId === 'string' ? query.goalId : undefined}
        />
      ) : assessments.status === 'rejected' ? (
        <main>
          <Card>
            <h1>Assessment status unavailable</h1>
            <p>Your draft is preserved. Reload to check your assessment before continuing.</p>
            <ButtonLink href="/training/plan/new">Try again</ButtonLink>
          </Card>
        </main>
      ) : goals.status === 'fulfilled' && approved.status === 'fulfilled' ? (
        typeof query.goalId === 'string' &&
        !goals.value.some((goal) => goal.id === query.goalId && !goal.archived) ? (
          <main>
            <Card>
              <h1>Goal unavailable</h1>
              <p>Choose one of your active goals to create a plan. Saved drafts are preserved.</p>
              <ButtonLink href="/training/plan/new">Choose a goal</ButtonLink>
            </Card>
          </main>
        ) : (
          <PlanWizardRoute
            ownerId={user.id}
            initialGoalId={typeof query.goalId === 'string' ? query.goalId : undefined}
            initialPurpose={query.purpose === 'RUNNING_FITNESS' ? 'RUNNING_FITNESS' : undefined}
            resume={resume.value}
            approvedPlans={approved.value}
            goals={goals.value.filter((goal) => !goal.archived)}
            feasibilityContext={feasibility.status === 'fulfilled' ? feasibility.value : undefined}
            assessmentStates={assessments.value}
            returningFromAssessment={query.fromAssessment === '1'}
          />
        )
      ) : (
        <main>
          <Card>
            <h1>Plan creation unavailable</h1>
            <p>Your goals could not be loaded. Your drafts and approved plans are preserved.</p>
            <ButtonLink href="/training/plan/new">Try again</ButtonLink>
          </Card>
        </main>
      )}
    </AppShell>
  )
}
