import { beforeEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
vi.mock('server-only', () => ({}))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => vi.fn() }))
vi.mock('./new/draft-approval-recovery', () => ({
  DraftApprovalRecovery: () => <button>Check whether plan was saved</button>,
}))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  plans: vi.fn(),
  goals: vi.fn(),
  plan: vi.fn(),
  revision: vi.fn(),
  measurement: vi.fn(),
  resume: vi.fn(),
  feasibility: vi.fn(),
  browserTimezone: vi.fn(),
  assessments: vi.fn(),
  activePlan: vi.fn(),
}))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: mocks.user,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class extends Error {},
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-running-coach-app-path': '/training/plan/refresh' }),
}))
vi.mock('@/server/athlete/browser-timezone', () => ({ getBrowserTimezone: mocks.browserTimezone }))
vi.mock('@/server/goals/feasibility', async (original) => ({
  ...(await original<typeof import('@/server/goals/feasibility')>()),
  readGoalFeasibilityContext: mocks.feasibility,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`Redirect ${path}`)
  },
}))
vi.mock('@/server/plans/refresh', () => ({
  listApprovedPlans: mocks.plans,
  getActiveTrainingPlan: mocks.activePlan,
}))
vi.mock('@/server/plans/assessment/preplan', async (original) => ({
  ...(await original<typeof import('@/server/plans/assessment/preplan')>()),
  listPrePlanAssessmentStates: mocks.assessments,
}))
vi.mock('@/server/plans/publication', async (original) => ({
  ...(await original<typeof import('@/server/plans/publication')>()),
  previewRevisionPublication: async () => {
    throw new Error('Publication unavailable')
  },
  readRevisionPublicationHistory: async () => [],
}))
vi.mock('@/server/provider/vault', async (original) => ({
  ...(await original<typeof import('@/server/provider/vault')>()),
  getProviderConnectionStatus: async () => ({ provider: 'INTERVALS', status: 'DISCONNECTED' }),
}))
vi.mock('@/server/plans/exchange/resume', () => ({ readPlanDraftResume: mocks.resume }))
vi.mock('@/server/plans/revisions', () => ({
  getTrainingPlan: mocks.plan,
  getPlanRevision: mocks.revision,
}))
vi.mock('@/server/goals/goals', () => ({ listGoals: mocks.goals }))
vi.mock('@/server/athlete/profile', () => ({ getMeasurementSystem: mocks.measurement }))
import RefreshPage from './refresh/page'
import NewPage from './new/page'
import HistoryPage from './[id]/page'
import HistoryLoading from './[id]/loading'
import WizardLoading from './new/loading'
import RefreshLoading from './refresh/loading'
import { PlanWizardRoute } from './new/plan-wizard-route'
import { refreshChoice, refreshPreview } from './refresh/plan-refresh.fixtures'
import { wizardGoal, wizardSetup } from './new/plan-wizard.fixtures'
import { OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { evaluateGoalFeasibility } from '@/lib/goal-feasibility'
import { unknownFeasibilityContext } from '@/lib/goal-feasibility.fixtures'
import { calendarToday } from '@/lib/training-calendar'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({ id: 'owner', role: 'USER', email: null })
  mocks.plans.mockResolvedValue([refreshChoice])
  mocks.goals.mockResolvedValue([wizardGoal])
  mocks.measurement.mockResolvedValue('METRIC')
  mocks.browserTimezone.mockResolvedValue('America/New_York')
  mocks.assessments.mockResolvedValue([])
  mocks.activePlan.mockResolvedValue(null)
  mocks.feasibility.mockResolvedValue(undefined)
  mocks.plan.mockResolvedValue({
    status: 'ACTIVE',
    id: refreshChoice.id,
    goal: { archived: false },
    currentRevisionId: refreshChoice.revisionId,
  })
  const revision = {
    id: refreshChoice.revisionId,
    revisionNumber: 1,
    approvedAt: new Date('2026-11-15T03:00:00Z'),
    snapshot: {
      schemaVersion: 1,
      macroPlan: refreshPreview.preview.refresh!.macroPlan,
      detailWindow: refreshPreview.preview.response.detailWindow,
      goal: wizardGoal,
      constraints: {
        sessionsPerWeek: 3,
        availableWeekdays: [0, 1, 2, 3, 4, 5, 6],
        maxSessionMinutes: 60,
        startDate: '2026-11-16',
        timezone: 'Asia/Tokyo',
      },
    },
    workouts: [
      {
        workoutId: 'historical-session',
        scheduledDate: new Date('2026-11-16T00:00:00Z'),
        timezone: 'Pacific/Honolulu',
        cancelled: false,
        definition: {
          schemaVersion: 1,
          name: 'Historical easy run',
          sport: 'RUNNING',
          steps: [
            {
              type: 'step',
              termination: { type: 'time', durationSeconds: 1800 },
              target: { type: 'free' },
            },
          ],
        },
      },
    ],
  }
  mocks.revision.mockResolvedValue(revision)
})

it('fails closed when assessment status cannot be loaded', async () => {
  mocks.assessments.mockRejectedValueOnce(new Error('private database error'))
  const page = await NewPage({ searchParams: Promise.resolve({ goalId: wizardGoal.id }) })
  const html = renderToStaticMarkup(page.props.children)
  expect(html).toContain('Assessment status unavailable')
  expect(html).not.toContain('private database error')
  expect(page.props.children.type).not.toBe(PlanWizardRoute)
})
const history = () =>
  HistoryPage({
    params: Promise.resolve({ id: refreshChoice.id }),
    searchParams: Promise.resolve({ revisionId: refreshChoice.revisionId }),
  })
it.each(['new', 'refresh'] as const)(
  'uses the authenticated browser fallback for the %s wizard deadline at UTC midnight',
  async (mode) => {
    mocks.feasibility.mockImplementation(async (_owner, _client, options) => ({
      ...unknownFeasibilityContext,
      today: calendarToday(options.browserTimezone ?? 'UTC', new Date('2027-01-01T01:00:00Z')),
    }))
    const page =
      mode === 'new'
        ? await NewPage()
        : await RefreshPage({ searchParams: Promise.resolve({ planId: refreshChoice.id }) })
    expect(mocks.feasibility).toHaveBeenCalledWith({ userId: 'owner' }, undefined, {
      browserTimezone: 'America/New_York',
    })
    const context = page.props.children.props.feasibilityContext
    expect(context.today).toBe('2026-12-31')
    expect(evaluateGoalFeasibility({ ...wizardGoal }, context).status).not.toBe('blocked')
    mocks.user.mockResolvedValue({ id: 'different-admin', role: 'ADMIN', email: null })
    if (mode === 'new') await NewPage()
    else await RefreshPage({ searchParams: Promise.resolve({}) })
    expect(mocks.feasibility).toHaveBeenLastCalledWith({ userId: 'different-admin' }, undefined, {
      browserTimezone: 'America/New_York',
    })
  },
)
it('uses a protected plan form skeleton without loading private draft data', async () => {
  const page = await WizardLoading()
  const html = renderToStaticMarkup(page.props.children)
  expect(html).toContain('data-plan-wizard-skeleton')
  expect(html).toContain('aria-busy="true"')
  expect(html).toContain('Loading your plan draft')
  expect(html).toContain('Create training plan')
  expect(html).toContain('Focus &amp; schedule')
  expect(html).toContain('Preparing your plan')
  expect(html).not.toContain('data-skeleton-field')
  expect(html).not.toContain('data-skeleton-weekday')
  expect(mocks.goals).not.toHaveBeenCalled()
  expect(mocks.plan).not.toHaveBeenCalled()
})
it('labels the refresh loading page correctly without reading a plan', async () => {
  const page = await RefreshLoading()
  const html = renderToStaticMarkup(page.props.children)
  expect(html).toContain('Update training plan')
  expect(html).toContain('Plan &amp; window')
  expect(html).not.toContain('Create training plan')
  expect(mocks.plan).not.toHaveBeenCalled()
})
it('uses a protected calendar skeleton for revision history without reading a revision', async () => {
  const page = await HistoryLoading()
  const html = renderToStaticMarkup(page.props.children)
  expect(html).toContain('data-calendar-skeleton="week"')
  expect(html).toContain('Loading training plan')
  expect(mocks.revision).not.toHaveBeenCalled()
  expect(mocks.plan).not.toHaveBeenCalled()
})
it('requires authentication for both refresh selection and revision recovery', async () => {
  mocks.user.mockResolvedValue(null)
  await expect(RefreshPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
    'Redirect /sign-in',
  )
  await expect(history()).rejects.toThrow('Redirect /sign-in')
  await expect(WizardLoading()).rejects.toThrow('Redirect /sign-in')
  expect(mocks.plans).not.toHaveBeenCalled()
  expect(mocks.revision).not.toHaveBeenCalled()
  expect(mocks.browserTimezone).not.toHaveBeenCalled()
  expect(mocks.feasibility).not.toHaveBeenCalled()
})
it('loads the selected approved plan into the shared wizard with owner-scoped reads', async () => {
  const page = await RefreshPage({ searchParams: Promise.resolve({ planId: refreshChoice.id }) })
  expect(mocks.plans).toHaveBeenCalledWith({ userId: 'owner' })
  expect(page.props.children.type).toBe(PlanWizardRoute)
  expect(page.props.children.props.refresh).toEqual(refreshChoice)
  mocks.user.mockResolvedValue({ id: 'different-admin', role: 'ADMIN', email: null })
  await RefreshPage({ searchParams: Promise.resolve({}) })
  expect(mocks.plans).toHaveBeenLastCalledWith({ userId: 'different-admin' })
})
it('offers an actionable selection when a URL refers to an unavailable plan', async () => {
  const page = await RefreshPage({ searchParams: Promise.resolve({ planId: 'foreign-plan' }) })
  expect(renderToStaticMarkup(page.props.children)).toContain('selected plan is unavailable')
})
it('binds Continue to an exact refresh draft and never falls back to another plan when unavailable', async () => {
  const resume = { goalId: wizardGoal.id, setup: { ...wizardSetup, mode: 'refresh' } }
  mocks.resume.mockResolvedValue(resume)
  const query = { planId: refreshChoice.id, draftId: wizardSetup.draftId }
  const page = await RefreshPage({ searchParams: Promise.resolve(query) })
  expect(mocks.resume).toHaveBeenCalledWith(
    { userId: 'owner' },
    { ...query, goalId: refreshChoice.goalId },
  )
  expect(page.props.children.props.resume).toEqual(resume)
  mocks.resume.mockRejectedValue(new OwnedResourceNotFoundError())
  const unavailable = await RefreshPage({ searchParams: Promise.resolve(query) })
  expect(renderToStaticMarkup(unavailable.props.children)).toContain('Draft unavailable')
})
it('keeps unavailable storage details out of refresh and history error screens', async () => {
  mocks.plans.mockRejectedValue(new Error('PRIVATE SQL'))
  mocks.plan.mockRejectedValue(new Error('PRIVATE SQL'))
  const refresh = renderToStaticMarkup(
    (await RefreshPage({ searchParams: Promise.resolve({}) })).props.children,
  )
  const saved = renderToStaticMarkup((await history()).props.children)
  expect(refresh).toContain('could not be loaded')
  expect(saved).toContain('plan or version is unavailable')
  expect(refresh + saved).not.toContain('PRIVATE SQL')
})
it('reads the exact owned historical revision and offers a recoverable snapshot', async () => {
  const page = await history()
  expect(mocks.revision).toHaveBeenCalledWith(
    { userId: 'owner' },
    refreshChoice.id,
    refreshChoice.revisionId,
  )
  const html = renderToStaticMarkup(page.props.children)
  expect(html).toContain('Download plan')
  expect(html).not.toContain('Original approved snapshot JSON')
  expect(html).not.toContain('<textarea')
  expect(html).toContain('role="radiogroup"')
  expect(html).toContain('View Historical easy run details')
  expect(html).not.toContain('Move session')
  expect(html).not.toContain('Workout steps')
  mocks.user.mockResolvedValue({ id: 'different-admin', role: 'ADMIN', email: null })
  await history()
  expect(mocks.revision).toHaveBeenLastCalledWith(
    { userId: 'different-admin' },
    refreshChoice.id,
    refreshChoice.revisionId,
  )
})

it('selects the exact immutable version and only offers publication for the current editable plan', async () => {
  const currentId = '00000000-0000-4000-8000-000000000777'
  mocks.plan.mockResolvedValue({
    status: 'ACTIVE',
    id: refreshChoice.id,
    currentRevisionId: currentId,
    goal: { archived: false },
  })
  const historical = (await history()).props.children.props
  expect(historical.data.revision.id).toBe(refreshChoice.revisionId)
  expect(historical.data.currentRevisionId).toBe(currentId)
  expect(historical.publication).toBeUndefined()
  expect(historical.data.revision.workouts[0].timezone).toBe('Pacific/Honolulu')
  expect(JSON.parse(historical.data.revision.downloadJson)).toMatchObject({
    revisionId: refreshChoice.revisionId,
    revisionNumber: 1,
    workouts: [{ workoutId: 'historical-session', timezone: 'Pacific/Honolulu' }],
  })
  mocks.plan.mockResolvedValue({
    status: 'ACTIVE',
    id: refreshChoice.id,
    currentRevisionId: refreshChoice.revisionId,
    goal: { archived: true },
  })
  const readOnly = (await history()).props.children.props
  expect(readOnly.data.canUpdate).toBe(false)
  expect(readOnly.publication).toBeUndefined()
  expect(readOnly.data.revision.downloadJson).toBe(historical.data.revision.downloadJson)
})

it('denies another owner and malformed version selection without falling back to a different snapshot', async () => {
  mocks.user.mockResolvedValue({ id: 'different-admin', role: 'ADMIN', email: null })
  mocks.revision.mockRejectedValue(new OwnedResourceNotFoundError())
  expect(renderToStaticMarkup((await history()).props.children)).toContain(
    'plan or version is unavailable',
  )
  expect(mocks.revision).toHaveBeenLastCalledWith(
    { userId: 'different-admin' },
    refreshChoice.id,
    refreshChoice.revisionId,
  )
  mocks.revision.mockClear()
  const invalid = await HistoryPage({
    params: Promise.resolve({ id: refreshChoice.id }),
    searchParams: Promise.resolve({ revisionId: ['invalid', 'ambiguous'] }),
  })
  expect(renderToStaticMarkup(invalid.props.children)).toContain('plan or version is unavailable')
  expect(mocks.revision).not.toHaveBeenCalled()
})

it.each(['CANCELED', 'COMPLETED'])(
  'keeps the current %s plan readable without Update or publication',
  async (status) => {
    mocks.plan.mockResolvedValue({
      id: refreshChoice.id,
      currentRevisionId: refreshChoice.revisionId,
      status,
      goal: { archived: false },
    })
    const screen = (await history()).props.children.props
    expect(screen.data.canUpdate).toBe(false)
    expect(screen.data.outcome).toBe(status === 'COMPLETED' ? 'Completed' : 'Canceled')
    expect(screen.publication).toBeUndefined()
    expect(screen.data.revision.downloadJson).toContain(refreshChoice.revisionId)
  },
)
