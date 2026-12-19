import { beforeEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('server-only', () => ({}))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
vi.mock('../../../access', () => ({
  getAppUser: async () => ({
    id: '123e4567-e89b-42d3-a456-426614174000',
    role: 'USER',
    email: null,
  }),
}))
vi.mock('@/server/goals/goals', () => ({
  getGoal: async () => ({
    id: '123e4567-e89b-42d3-a456-426614174001',
    archived: false,
    type: 'COMPLETION',
    distanceMeters: 5000,
    targetTimeSeconds: null,
    targetCount: null,
    measurementWindow: null,
  }),
}))
vi.mock('@/server/athlete/browser-timezone', () => ({ getBrowserTimezone: async () => 'UTC' }))
const { measurement } = vi.hoisted(() => ({ measurement: vi.fn().mockResolvedValue('METRIC') }))
vi.mock('@/server/athlete/profile', () => ({ getMeasurementSystem: measurement }))
vi.mock('@/server/goals/feasibility', () => ({ readGoalFeasibilityContext: async () => ({}) }))
vi.mock('@/lib/goal-feasibility', () => ({
  evaluateGoalFeasibility: () => ({ assessmentRecommendation: 'optional_easy_session' }),
}))
const { getAssessment, findDraft, listActivities } = vi.hoisted(() => ({
  getAssessment: vi.fn().mockResolvedValue(null),
  findDraft: vi.fn().mockResolvedValue(null),
  listActivities: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/server/plans/assessment/preplan', () => ({
  getPrePlanAssessment: getAssessment,
  listPrePlanAssessmentActivities: listActivities,
}))
vi.mock('@/server/plans/publication', () => ({
  previewPrePlanAssessmentPublication: vi.fn().mockResolvedValue({ changes: [] }),
}))
vi.mock('@/server/plans/exchange/resume', () => ({ findInitialDraftForGoal: findDraft }))
vi.mock('@/server/provider/vault', () => ({
  getProviderConnectionStatus: vi.fn().mockResolvedValue({ status: 'CONNECTED' }),
}))
vi.mock('./actions', () => ({
  matchAssessmentAction: vi.fn(),
  skipAndCreatePlanAction: vi.fn(),
  startAssessmentAction: vi.fn(),
  updateAssessmentSettingsAction: vi.fn(),
}))
vi.mock('./assessment-publication', () => ({
  AssessmentPublication: () => <button>Review publication</button>,
}))
vi.mock('./reschedule-assessment', () => ({
  RescheduleAssessment: () => <button>Reschedule assessment</button>,
}))

import GoalAssessmentPage from './page'

beforeEach(() => {
  vi.clearAllMocks()
  measurement.mockResolvedValue('METRIC')
})

const pendingAssessment = {
  id: 'assessment',
  status: 'PENDING',
  scheduledDate: new Date('2026-12-15T00:00:00Z'),
  updatedAt: new Date('2026-12-15T00:00:00Z'),
  continuousRunning: 'unsure',
  timezone: 'UTC',
  definition: {
    schemaVersion: 1,
    name: 'Optional easy running assessment',
    sport: 'RUNNING',
    steps: [
      {
        type: 'step',
        name: 'Easy running',
        termination: { type: 'time', durationSeconds: 1200 },
        target: { type: 'free' },
      },
    ],
  },
}

it('renders its content inside the existing Goals shell without a second navigation', async () => {
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html.match(/<main\b/g)).toHaveLength(1)
  expect(html).not.toContain('<nav')
  expect(html).toContain('Start your easy assessment')
  expect(html).toContain('Your starting point')
  expect(html).toContain('Back to plan setup')
  expect(html).toContain('Skip assessment and create plan')
})

it('shows publication, date and Garmin sync in the requested order', async () => {
  getAssessment.mockResolvedValueOnce(pendingAssessment)
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('up to 20 minutes')
  expect(html).toContain('Publish to Intervals.icu')
  expect(html).toContain('Garmin Sync')
  expect(html).toContain('Review publication')
  expect(html).toContain('Reschedule assessment')
  expect(html).toContain('Open Garmin Sync')
  expect(html).toContain('Skip assessment and create plan')
  expect(html.indexOf('Review publication')).toBeLessThan(html.indexOf('Reschedule assessment'))
  expect(html.indexOf('Reschedule assessment')).toBeLessThan(html.indexOf('Open Garmin Sync'))
})

it('prevents using an assessment with an unrelated draft before reconciling it', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    setup: { draftId: '123e4567-e89b-42d3-a456-426614174124', maxSessionMinutes: 20 },
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ draftId }),
    }),
  )
  expect(html).toContain('This assessment belongs to a different draft')
  expect(html).toContain('Open existing assessment')
  expect(html).not.toContain('Review publication')
  expect(html).toContain('Skip assessment and create plan')
})

it('keeps the recovery path available when recorded activity is no longer usable', async () => {
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: null,
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('Choose another recorded run.')
  expect(html).toContain('Open Garmin Sync')
  expect(html).toContain('Skip assessment and create plan')
  expect(html).not.toContain('Review publication')
  expect(html).not.toContain('Create training plan')
})

it('lets a previously recorded run be reviewed without losing the selected draft', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'RECORDED',
    result: { durationSeconds: 900 },
  })
  listActivities.mockResolvedValueOnce([
    {
      id: 'run',
      startedAt: new Date('2026-12-16T00:00:00Z'),
      activityTitle: 'Easy run',
      distanceMeters: null,
    },
  ])
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ draftId }),
    }),
  )
  expect(html).toContain('Review and record your run')
  expect(html).toContain('Easy run')
  expect(html).toContain(`name="draftId" value="${draftId}"`)
  expect(html).toContain('Record selected activity')
  expect(html).toContain('Skip assessment and create plan')
  expect(html).not.toContain('Review publication')
})

it('blocks the old duration and offers an update when the saved draft limit changed', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    scheduledDate: new Date('2090-12-15T00:00:00Z'),
    setup: { draftId, maxSessionMinutes: 20 },
    draftLimitConflict: true,
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ draftId }),
    }),
  )
  expect(html).toContain('longer than the saved draft limit')
  expect(html).toContain('Update assessment')
  expect(html).toContain('Reschedule assessment')
  expect(html).not.toContain('Save a new assessment date before updating')
  expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Update assessment/)
  expect(html).not.toContain('Try up to 20 minutes')
})

it('lets a missed over-limit assessment be rescheduled and explains a failed update', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    scheduledDate: new Date('2020-01-01T00:00:00Z'),
    setup: { draftId, maxSessionMinutes: 20 },
    draftLimitConflict: true,
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ draftId, error: 'start' }),
    }),
  )
  expect(html).toContain('Save a new assessment date before updating the workout')
  expect(html).toContain('The assessment could not be updated')
  expect(html).toContain('Reschedule assessment')
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Update assessment/)
  expect(html).toContain(`name="draftId" value="${draftId}"`)
  expect(html).toContain('Skip assessment and create plan')
})

it('explains how to retry when a run cannot be recorded', async () => {
  getAssessment.mockResolvedValueOnce(pendingAssessment)
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ error: 'record' }),
    }),
  )
  expect(html).toContain('This run could not be recorded')
  expect(html).toContain('Sync Garmin and choose an available run')
})

it('keeps the result and plan action visible after recording an assessment', async () => {
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: { durationSeconds: 900, distanceMeters: 2000 },
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('Assessment recorded.')
  expect(html).toContain('15 min')
  expect(html).toContain('2.00 km')
  expect(html).toContain('Create training plan')
  expect(html).not.toContain('Review publication')
})

it('formats recorded pace after rounding total seconds', async () => {
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: { durationSeconds: 600, distanceMeters: 1600, paceSecondsPerKm: 359.6 },
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('6:00 /km')
  expect(html).not.toContain('5:60')
})

it('shows candidate dates in the assessment timezone and distance in the selected units', async () => {
  measurement.mockResolvedValueOnce('IMPERIAL')
  getAssessment.mockResolvedValueOnce({ ...pendingAssessment, timezone: 'Asia/Tokyo' })
  listActivities.mockResolvedValueOnce([
    {
      id: 'run',
      startedAt: new Date('2026-12-15T15:30:00Z'),
      activityTitle: 'Early run',
      distanceMeters: { toNumber: () => 1609.344 },
    },
  ])
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('2026-12-16')
  expect(html).toContain('1.00 mi')
})

it('preserves the selected draft through assessment and offers it after recording', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: { durationSeconds: 900, distanceMeters: 2000 },
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ draftId }),
    }),
  )
  expect(html).toContain(`fromAssessment=1&amp;draftId=${draftId}`)
  expect(html).toContain(`goalId=123e4567-e89b-42d3-a456-426614174001&amp;draftId=${draftId}`)
  expect(findDraft).not.toHaveBeenCalled()
})

it('finds the existing initial draft when opening a recorded assessment from the calendar', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  findDraft.mockResolvedValueOnce(draftId)
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: { durationSeconds: 900, distanceMeters: 2000 },
  })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain(`draftId=${draftId}`)
})
