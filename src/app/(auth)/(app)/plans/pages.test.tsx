import { beforeEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { unavailableGarminSyncState } from '@/lib/garmin-sync-state'
vi.mock('server-only', () => ({}))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => vi.fn() }))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  overview: vi.fn(),
  goals: vi.fn(),
  goal: vi.fn(),
  approved: vi.fn(),
  resume: vi.fn(),
  provider: vi.fn(),
  publication: vi.fn(),
  trainingSync: vi.fn(),
}))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: mocks.user,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class extends Error {},
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/server/athlete/browser-timezone', () => ({
  getBrowserTimezone: async () => 'America/New_York',
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`Redirect ${path}`)
  },
  notFound: () => {
    throw new Error('Not found')
  },
}))
vi.mock('@/server/athlete/profile', () => ({ getMeasurementSystem: async () => 'METRIC' }))
vi.mock('@/server/plans/overview', () => ({ getPlansOverview: mocks.overview }))
vi.mock('@/server/provider/vault', () => ({ getProviderConnectionStatus: mocks.provider }))
vi.mock('@/server/garmin/training-sync', () => ({ getTrainingSyncState: mocks.trainingSync }))
vi.mock('@/server/plans/publication', async (original) => ({
  ...(await original<typeof import('@/server/plans/publication')>()),
  previewRevisionPublication: mocks.publication,
}))
vi.mock('@/server/plans/assessment/preplan', async (original) => ({
  ...(await original<typeof import('@/server/plans/assessment/preplan')>()),
  listPrePlanAssessmentStates: async () => [],
}))
vi.mock('@/server/plans/refresh', () => ({
  listApprovedPlans: mocks.approved,
  getActiveTrainingPlan: async () => null,
}))
vi.mock('@/server/plans/exchange/resume', () => ({ readPlanDraftResume: mocks.resume }))
vi.mock('@/server/goals/goals', async (original) => ({
  ...(await original<typeof import('@/server/goals/goals')>()),
  listGoals: mocks.goals,
  getEditableGoal: mocks.goal,
}))
vi.mock('@/server/goals/feasibility', () => ({ readGoalFeasibilityContext: async () => undefined }))
import { OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { GoalReadOnlyError } from '@/server/goals/goals'
import PlansPage from './page'
import PlansLoading from './loading'
import NewPlanPage from '../training/plan/new/page'
import LegacyPage from '../goals/[id]/export/page'
import { PlanWizardRoute } from '../training/plan/new/plan-wizard-route'
import { PlansRoute } from './plans-route'
import { PlansScreen } from './plans-screen'
import { wizardGoal, wizardSetup } from '../training/plan/new/plan-wizard.fixtures'
import { refreshChoice } from '../training/plan/refresh/plan-refresh.fixtures'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({ id: 'owner', role: 'USER', email: null })
  mocks.overview.mockResolvedValue({ assessments: [], plans: [], drafts: [] })
  mocks.goals.mockResolvedValue([wizardGoal])
  mocks.goal.mockResolvedValue(wizardGoal)
  mocks.approved.mockResolvedValue([])
  mocks.provider.mockResolvedValue({ status: 'CONNECTED' })
  mocks.trainingSync.mockResolvedValue({ ...unavailableGarminSyncState, status: 'IDLE' })
})
const legacy = (id = wizardGoal.id) => LegacyPage({ params: Promise.resolve({ id }) })

it('shows current versions, linked goals, lifecycle actions and recoverable stale drafts', () => {
  const html = renderToStaticMarkup(
    <PlansScreen
      data={{
        assessments: [],
        plans: [
          {
            id: 'saved-plan',
            goalId: wizardGoal.id,
            goalName: wizardGoal.name,
            archived: false,
            status: 'ACTIVE',
            endedAt: null,
            revisionId: 'revision',
            cleanup: 'kept',
            publication: 'unsent',
            nextSession: null,
            progress: null,
            revisionNumber: 3,
            detailWindow: { startDate: '2026-12-07', endDate: '2027-01-03' },
          },
        ],
        drafts: [
          {
            id: 'stale-draft',
            goalId: wizardGoal.id,
            goalName: wizardGoal.name,
            planId: 'saved-plan',
            state: 'GENERATED',
            version: 0,
            resumable: false,
            recoveryJson: '{}',
          },
        ],
      }}
    />,
  )
  expect(html).not.toContain('Latest version:')
  expect(html).toContain(`/goals/${wizardGoal.id}/edit`)
  expect(html).not.toContain('/training/plan/saved-plan#plan-history')
  expect(html).toContain(`aria-label="Plan actions for ${wizardGoal.name}"`)
  expect(html).toContain('Dec 7, 2026')
  expect(html).toContain('Drafts')
  expect(html).not.toContain('Continue draft')
})
it('authenticates Plans, loading, wizard and legacy links before any private reads', async () => {
  mocks.user.mockResolvedValue(null)
  for (const load of [PlansPage, PlansLoading, NewPlanPage, legacy])
    await expect(load()).rejects.toThrow('Redirect /sign-in')
  expect(mocks.overview).not.toHaveBeenCalled()
  expect(mocks.publication).not.toHaveBeenCalled()
  expect(mocks.trainingSync).not.toHaveBeenCalled()
  expect(mocks.goals).not.toHaveBeenCalled()
  expect(mocks.goal).not.toHaveBeenCalled()
})
it.each(['USER', 'ADMIN'])('loads the same owner-scoped overview for %s', async (role) => {
  mocks.user.mockResolvedValue({ id: 'different-owner', role, email: null })
  const page = await PlansPage()
  expect(mocks.overview).toHaveBeenCalledWith({ userId: 'different-owner' })
  expect(mocks.provider).toHaveBeenCalledWith({ userId: 'different-owner' }, 'INTERVALS')
  expect(mocks.trainingSync).toHaveBeenCalledWith({ userId: 'different-owner' })
  expect(page.props.children.props.trainingSync).toMatchObject({ status: 'IDLE' })
  expect(page.props.children.type).toBe(PlansRoute)
  const html = renderToStaticMarkup(page.props.children)
  expect(html).toContain('No active plans')
  expect(html).toContain('href="/training/plan/new"')
})
it('has a protected loading state and a safe retry state without exposing storage errors', async () => {
  expect(renderToStaticMarkup((await PlansLoading()).props.children)).toContain(
    'Loading your plans',
  )
  expect(mocks.overview).not.toHaveBeenCalled()
  mocks.overview.mockRejectedValue(new Error('PRIVATE SQL'))
  const html = renderToStaticMarkup((await PlansPage()).props.children)
  expect(html).toContain('Plans unavailable')
  expect(html).toContain('Try again')
  expect(html).not.toContain('PRIVATE SQL')
})
it('uses the owner-scoped review for the status and publish action on the plan card', async () => {
  const plan = {
    id: refreshChoice.id,
    revisionId: refreshChoice.revisionId,
    status: 'ACTIVE',
    archived: false,
    publication: 'partial',
  }
  mocks.user.mockResolvedValue({ id: 'other-owner', role: 'ADMIN', email: null })
  mocks.overview.mockResolvedValue({ assessments: [], plans: [plan], drafts: [] })
  mocks.publication.mockResolvedValue({
    changes: [],
    workouts: [
      {
        status: 'SUCCESS',
        operation: 'CREATE',
        fromEarlierRevision: false,
        cancelled: false,
        unavailableReason: null,
      },
    ],
  })

  const page = await PlansPage()

  expect(mocks.publication).toHaveBeenCalledExactlyOnceWith(
    { userId: 'other-owner' },
    { planId: plan.id, expectedRevisionId: plan.revisionId },
  )
  expect(page.props.children.props.data.plans).toEqual([
    { ...plan, hasPublicationChanges: false, publicationStatus: 'Published to Intervals.icu' },
  ])
})
it('uses the canonical Plans wizard with approved plan choices and owner-validated draft goal context', async () => {
  mocks.approved.mockResolvedValue([refreshChoice])
  const plans = await NewPlanPage()
  const goal = await NewPlanPage({ searchParams: Promise.resolve({ goalId: wizardGoal.id }) })
  expect(plans.props.children.type).toBe(PlanWizardRoute)
  expect(goal.props.children.type).toBe(PlanWizardRoute)
  expect(goal.props.children.props.initialGoalId).toBe(wizardGoal.id)
  expect(goal.props.children.props.approvedPlans).toEqual([refreshChoice])
  expect(mocks.goals).toHaveBeenCalledWith({ userId: 'owner' })
  const unavailable = await NewPlanPage({
    searchParams: Promise.resolve({ goalId: 'foreign-goal' }),
  })
  expect(renderToStaticMarkup(unavailable.props.children)).toContain('Goal unavailable')
})
it('redirects an owned legacy request to the shared wizard with its goal context without creating anything', async () => {
  await expect(legacy()).rejects.toThrow(`Redirect /training/plan/new?goalId=${wizardGoal.id}`)
  expect(mocks.goal).toHaveBeenCalledWith({ userId: 'owner' }, wizardGoal.id, 'America/New_York')
})
it('loads the exact server draft before rendering Continue, and fails closed for unavailable drafts', async () => {
  const resume = { goalId: wizardGoal.id, setup: wizardSetup }
  mocks.resume.mockResolvedValue(resume)
  const query = { goalId: wizardGoal.id, draftId: wizardSetup.draftId }
  const page = await NewPlanPage({ searchParams: Promise.resolve(query) })
  expect(mocks.resume).toHaveBeenCalledWith({ userId: 'owner' }, { ...query, planId: null })
  expect(page.props.children.props.resume).toEqual(resume)
  mocks.resume.mockRejectedValue(new OwnedResourceNotFoundError())
  const unavailable = await NewPlanPage({ searchParams: Promise.resolve(query) })
  expect(renderToStaticMarkup(unavailable.props.children)).toContain('Draft unavailable')
  mocks.resume.mockClear()
  mocks.user.mockResolvedValue(null)
  await expect(NewPlanPage({ searchParams: Promise.resolve(query) })).rejects.toThrow(
    'Redirect /sign-in',
  )
  expect(mocks.resume).not.toHaveBeenCalled()
})
it('rejects malformed, foreign and archived goal links without leaking private context', async () => {
  await expect(legacy('invalid')).rejects.toThrow('Not found')
  expect(mocks.goal).not.toHaveBeenCalled()
  mocks.user.mockResolvedValue({ id: 'different-admin', role: 'ADMIN', email: null })
  mocks.goal.mockRejectedValue(new OwnedResourceNotFoundError())
  await expect(legacy()).rejects.toThrow('Not found')
  expect(mocks.goal).toHaveBeenLastCalledWith(
    { userId: 'different-admin' },
    wizardGoal.id,
    'America/New_York',
  )
  mocks.goal.mockRejectedValue(new GoalReadOnlyError())
  await expect(legacy()).rejects.toThrow('Redirect /goals')
})
