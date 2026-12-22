import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  assessment: vi.fn(),
  measurement: vi.fn(),
  page: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('Not found')
  },
}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
vi.mock('@/server/athlete/profile', () => ({ getMeasurementSystem: mocks.measurement }))
vi.mock('../../../access', () => ({ getAppUser: mocks.user }))
vi.mock('../../../account-unavailable', () => ({ AccountUnavailable: () => null }))
vi.mock('../../../app-shell', () => ({ AppShell: () => null }))
vi.mock('@/server/plans/assessment/preplan', () => ({
  getPrePlanAssessmentById: mocks.assessment,
}))
vi.mock('../../../goals/[id]/assessment/assessment-page', () => ({ default: mocks.page }))

import { OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { AppShell } from '../../../app-shell'
import Page from './page'

const assessmentId = '00000000-0000-4000-8000-000000000111'
const goalId = '00000000-0000-4000-8000-000000000222'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.user.mockResolvedValue({ id: 'owner', role: 'USER', email: null })
  mocks.measurement.mockResolvedValue('IMPERIAL')
  mocks.assessment.mockImplementation((owner) => {
    if (owner.userId !== 'owner') throw new OwnedResourceNotFoundError()
    return { id: assessmentId, goalId }
  })
  mocks.page.mockResolvedValue(null)
})

it('opens the assessment using its own identifier for its owner', async () => {
  const page = await Page({ params: Promise.resolve({ id: assessmentId }) })
  expect(mocks.assessment).toHaveBeenCalledWith({ userId: 'owner' }, assessmentId)
  expect(mocks.page).toHaveBeenCalledOnce()
  expect(page.type).toBe(AppShell)
  expect(page.props).toMatchObject({
    user: { id: 'owner' },
    measurementSystem: 'IMPERIAL',
  })
  expect(mocks.page.mock.calls[0][0].measurementSystem).toBe('IMPERIAL')
  expect(mocks.measurement).toHaveBeenCalledTimes(1)
})

it('opens an owner assessment for a fitness plan without a goal', async () => {
  mocks.assessment.mockResolvedValue({ id: assessmentId, goalId: null })
  const page = await Page({ params: Promise.resolve({ id: assessmentId }) })
  expect(mocks.page).toHaveBeenCalledOnce()
  expect(page.type).toBe(AppShell)
  const props = mocks.page.mock.calls[0][0]
  expect(await props.params).toEqual({ id: null })
  expect(props.selectedAssessment.goalId).toBeNull()
})

it('keeps the app shell available if measurement preferences cannot be loaded', async () => {
  mocks.measurement.mockRejectedValueOnce(new Error('unavailable'))
  const page = await Page({ params: Promise.resolve({ id: assessmentId }) })
  expect(page.type).toBe(AppShell)
  expect(page.props.measurementSystem).toBe('METRIC')
  expect(mocks.page.mock.calls[0][0].measurementSystem).toBe('METRIC')
})

it('does not expose another owner’s assessment', async () => {
  mocks.user.mockResolvedValue({ id: 'other', role: 'USER', email: null })
  await expect(Page({ params: Promise.resolve({ id: assessmentId }) })).rejects.toThrow('Not found')
  expect(mocks.page).not.toHaveBeenCalled()
})
