import { beforeEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('server-only', () => ({}))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`)
  },
}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => vi.fn() }))
vi.mock('@/components/ui/Select', () => ({
  Select: ({ label, options }: { label: string; options: { value: string; label: string }[] }) => (
    <div>
      <span>{label}</span>
      {options.map((option) => (
        <span key={option.value}>{option.label}</span>
      ))}
    </div>
  ),
}))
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
const { getGarminSync } = vi.hoisted(() => ({
  getGarminSync: vi.fn().mockResolvedValue({
    connection: 'connected',
    streams: ['activities', 'daily_summary', 'sleep'].map((streamId) => ({
      streamId,
      status: 'idle',
      reason: null,
      lastSuccessAt: null,
      retryAt: null,
    })),
  }),
}))
vi.mock('@/server/garmin/incremental-sync', () => ({
  getGarminIncrementalSyncState: getGarminSync,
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

import GoalAssessmentPage from './assessment-page'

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

it('renders a fitness assessment without requiring a goal', async () => {
  const selectedAssessment = {
    ...pendingAssessment,
    userId: '123e4567-e89b-42d3-a456-426614174000',
    setupId: '123e4567-e89b-42d3-a456-426614174003',
    goalId: null,
    policyVersion: 'initial-assessment-v2',
    createdAt: new Date('2026-12-15T00:00:00Z'),
    activityId: null,
    result: null,
    effort: null,
    discomfort: null,
    stoppedEarly: null,
    setup: null,
    plan: null,
    draftLimitConflict: false,
  }
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: null }),
      selectedAssessment,
    }),
  )
  expect(html).toContain('Your easy assessment')
  expect(html).toContain('purpose=RUNNING_FITNESS')
  expect(html).not.toContain('Skip assessment and create plan')
})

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

it('shows the assessment date, publication and Garmin sync in order', async () => {
  getAssessment.mockResolvedValueOnce(pendingAssessment)
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('up to 20 minutes')
  expect(html).toContain('Publish to Intervals.icu')
  expect(html).toContain(
    'Send this workout to Intervals.icu for Garmin Connect, then sync your watch.',
  )
  expect(html).toContain('Garmin Sync')
  expect(html).toContain('Review publication')
  expect(html).toContain('Reschedule assessment')
  expect(html).not.toContain('Adjust assessment')
  expect(html).not.toContain('Maximum time for this session')
  expect(html).toContain('Sync Garmin activities')
  expect(html).not.toContain('Skip assessment and create plan')
  expect(html.indexOf('Reschedule assessment')).toBeLessThan(html.indexOf('Review publication'))
  expect(html.indexOf('Review publication')).toBeLessThan(html.indexOf('Sync Garmin activities'))
  expect(getGarminSync).toHaveBeenCalledWith(
    expect.objectContaining({ userId: '123e4567-e89b-42d3-a456-426614174000' }),
  )
})

it('keeps the assessment available when Garmin status cannot be read', async () => {
  getAssessment.mockResolvedValueOnce(pendingAssessment)
  getGarminSync.mockRejectedValueOnce(new Error('Storage unavailable'))
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('Sync Garmin activities')
  expect(html).toContain('Review publication')
})

it('lets the athlete choose a synced run and confirm it explicitly', async () => {
  getAssessment.mockResolvedValueOnce(pendingAssessment)
  listActivities.mockResolvedValueOnce([
    {
      id: 'synced-run',
      startedAt: new Date('2026-12-16T00:00:00Z'),
      activityTitle: 'Morning run',
      distanceMeters: null,
    },
  ])
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  )
  expect(html).toContain('Choose the Garmin run you completed')
  expect(html).toContain('Select a recorded run')
  expect(html).toContain('How did it feel? (optional)')
  expect(html).not.toContain('Did you stop early?')
  expect(html).not.toContain('Did you notice discomfort?')
  expect(html).toContain('Record selected activity')
})

it.each(['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'])(
  'does not offer skipping after an assessment has entered %s',
  async (status) => {
    getAssessment.mockResolvedValueOnce({ ...pendingAssessment, status, result: null })
    const html = renderToStaticMarkup(
      await GoalAssessmentPage({
        params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      }),
    )
    expect(html).not.toContain('Skip assessment and create plan')
  },
)

it('explains a stale skip request after an assessment has started', async () => {
  getAssessment.mockResolvedValueOnce(pendingAssessment)
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ error: 'assessment-required' }),
    }),
  )
  expect(html).toContain('Complete the assessment and record your run')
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
  expect(html).not.toContain('Skip assessment and create plan')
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
      searchParams: Promise.resolve({ recorded: '1' }),
    }),
  )
  expect(html).toContain('Choose another recorded run.')
  expect(html).toContain('Sync Garmin activities')
  expect(html).not.toContain('Skip assessment and create plan')
  expect(html).not.toContain('Review publication')
  expect(html).not.toContain('Create training plan')
})

it('stays on assessment recovery when the recorded run has no usable data', async () => {
  getAssessment.mockResolvedValueOnce({ ...pendingAssessment, status: 'NO_DATA', result: null })
  const html = renderToStaticMarkup(
    await GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ recorded: '1' }),
    }),
  )
  expect(html).toContain('No usable or consistent activity data was recorded')
  expect(html).toContain('Sync Garmin activities')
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
  expect(html).not.toContain('Skip assessment and create plan')
  expect(html).not.toContain('Review publication')
})

it('asks for a compatible plan limit when the saved draft limit changed', async () => {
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
  expect(html).toContain('Increase the session limit')
  expect(html).toContain('Reschedule assessment')
  expect(html).not.toContain('Save a new assessment date before updating')
  expect(html).not.toContain('Update assessment')
  expect(html).not.toContain('Try up to 20 minutes')
})

it('lets a missed over-limit assessment be rescheduled', async () => {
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
  expect(html).toContain('Increase the session limit')
  expect(html).toContain('Reschedule assessment')
  expect(html).not.toContain('Update assessment')
  expect(html).not.toContain('Skip assessment and create plan')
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

it('returns a completed assessment to plan setup with a confirmation', async () => {
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: {
      activityId: '123e4567-e89b-42d3-a456-426614174005',
      startedAt: '2026-12-16T00:00:00Z',
      source: 'GARMIN' as const,
      durationSeconds: 900,
      durationBasis: 'timer' as const,
      elapsedDurationSeconds: 900,
      movingDurationSeconds: 900,
      distanceMeters: 2000,
      paceSecondsPerKm: 450,
      averageHrBpm: null,
      maxHrBpm: null,
      splits: [],
      reliability: 'paired_observation' as const,
    },
  })
  await expect(
    GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ recorded: '1' }),
    }),
  ).rejects.toThrow(
    'redirect:/training/plan/new?goalId=123e4567-e89b-42d3-a456-426614174001&fromAssessment=1&notice=assessment-recorded',
  )
})

it('returns a completed fitness assessment to its saved draft', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  const selectedAssessment = {
    ...pendingAssessment,
    userId: '123e4567-e89b-42d3-a456-426614174000',
    setupId: '123e4567-e89b-42d3-a456-426614174003',
    goalId: null,
    policyVersion: 'initial-assessment-v2',
    createdAt: new Date('2026-12-15T00:00:00Z'),
    activityId: '123e4567-e89b-42d3-a456-426614174005',
    status: 'READY_TO_PLAN',
    result: {
      activityId: '123e4567-e89b-42d3-a456-426614174005',
      startedAt: '2026-12-16T00:00:00Z',
      source: 'GARMIN' as const,
      durationSeconds: 900,
      durationBasis: 'timer' as const,
      elapsedDurationSeconds: 900,
      movingDurationSeconds: 900,
      distanceMeters: 2000,
      paceSecondsPerKm: 450,
      averageHrBpm: null,
      maxHrBpm: null,
      splits: [],
      reliability: 'paired_observation' as const,
    },
    effort: null,
    discomfort: null,
    stoppedEarly: null,
    setup: { draftId, maxSessionMinutes: 20 },
    plan: null,
    draftLimitConflict: false,
  }
  await expect(
    GoalAssessmentPage({
      params: Promise.resolve({ id: null }),
      selectedAssessment,
      searchParams: Promise.resolve({ recorded: '1' }),
    }),
  ).rejects.toThrow(
    `redirect:/training/plan/new?purpose=RUNNING_FITNESS&fromAssessment=1&draftId=${draftId}&notice=assessment-recorded`,
  )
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

it('returns to the selected draft after recording', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: { durationSeconds: 900, distanceMeters: 2000 },
  })
  await expect(
    GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
      searchParams: Promise.resolve({ draftId, recorded: '1' }),
    }),
  ).rejects.toThrow(
    `redirect:/training/plan/new?goalId=123e4567-e89b-42d3-a456-426614174001&fromAssessment=1&draftId=${draftId}&notice=assessment-recorded`,
  )
  expect(findDraft).not.toHaveBeenCalled()
})

it('finds the initial draft when reopening a completed assessment', async () => {
  const draftId = '123e4567-e89b-42d3-a456-426614174123'
  findDraft.mockResolvedValueOnce(draftId)
  getAssessment.mockResolvedValueOnce({
    ...pendingAssessment,
    status: 'READY_TO_PLAN',
    result: { durationSeconds: 900, distanceMeters: 2000 },
  })
  await expect(
    GoalAssessmentPage({
      params: Promise.resolve({ id: '123e4567-e89b-42d3-a456-426614174001' }),
    }),
  ).rejects.toThrow(
    `redirect:/training/plan/new?goalId=123e4567-e89b-42d3-a456-426614174001&fromAssessment=1&draftId=${draftId}`,
  )
})
