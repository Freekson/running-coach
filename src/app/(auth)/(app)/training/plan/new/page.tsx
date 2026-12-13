import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import { getOwnerContext } from '@/server/authorization/ownership'
import { listGoals } from '@/server/goals/goals'
import { readGoalFeasibilityContext } from '@/server/goals/feasibility'
import { listApprovedPlans } from '@/server/plans/refresh'
import { readPlanDraftResume } from '@/server/plans/exchange/resume'
import { getPrePlanAssessment } from '@/server/plans/assessment/preplan'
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
  const [goals, measurement, feasibility, approved, resume, prePlanAssessment] =
    await Promise.allSettled([
      listGoals(owner),
      getMeasurementSystem(owner),
      readGoalFeasibilityContext(owner, undefined, { browserTimezone }),
      listApprovedPlans(owner),
      query.draftId === undefined
        ? Promise.resolve(undefined)
        : readPlanDraftResume(owner, {
            draftId: query.draftId,
            goalId: query.goalId,
            planId: null,
          }),
      typeof query.goalId === 'string' && /^[0-9a-f-]{36}$/i.test(query.goalId)
        ? getPrePlanAssessment(owner, query.goalId)
        : Promise.resolve(null),
    ])
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      {resume.status === 'rejected' ? (
        <DraftUnavailable />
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
            resume={resume.value}
            approvedPlans={approved.value}
            goals={goals.value.filter((goal) => !goal.archived)}
            feasibilityContext={feasibility.status === 'fulfilled' ? feasibility.value : undefined}
            assessmentAlreadyRecorded={
              prePlanAssessment.status === 'fulfilled' &&
              prePlanAssessment.value?.status === 'READY_TO_PLAN'
            }
            assessmentWasSkipped={
              prePlanAssessment.status === 'fulfilled' &&
              prePlanAssessment.value?.status === 'SKIPPED'
            }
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
