import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { GoalForm } from './goal-form'
import { unknownFeasibilityContext } from '@/lib/goal-feasibility.fixtures'
import type { GoalFields } from './goal-view'

const initial: GoalFields = {
  name: 'Synthetic marathon goal',
  type: 'COMPLETION',
  distanceKm: '42.195',
  targetTime: '',
  targetDate: '2026-12-12',
  surface: 'ANY',
  elevationGainM: '',
  sessionsPerWeek: '',
  measurementWindow: 'WEEK',
}
const meta = {
  title: 'Goals/Feasibility',
  component: GoalForm,
  args: {
    initial,
    onSave: async () => {},
    onClose: () => {},
    feasibilityContext: unknownFeasibilityContext,
  },
} satisfies Meta<typeof GoalForm>
export default meta
type Story = StoryObj<typeof meta>
export const UnknownHistory: Story = {}
export const BlockedPerformance: Story = {
  args: {
    initial: {
      ...initial,
      type: 'PERFORMANCE',
      distanceKm: '5',
      targetTime: '00:10:00',
      targetDate: '',
    },
    feasibilityContext: { ...unknownFeasibilityContext, background: 'currently_training' },
  },
}
export const BlockedNoviceDeadline: Story = {
  args: { feasibilityContext: { ...unknownFeasibilityContext, background: 'new_runner' } },
}
export const CautionWithoutDeadline: Story = {
  args: {
    initial: { ...initial, targetDate: '' },
    feasibilityContext: { ...unknownFeasibilityContext, background: 'new_runner' },
  },
}
export const ExperiencedRunner: Story = {
  args: {
    feasibilityContext: {
      ...unknownFeasibilityContext,
      background: 'currently_training',
      evidence: {
        ...unknownFeasibilityContext.evidence,
        coverage: 'sufficient',
        recentRuns: 12,
        longestRunMeters: 35000,
        weeklyDistanceMeters: 70000,
        weeklyRuns: 5,
      },
    },
  },
}
export const WeeklyFrequency: Story = {
  args: {
    initial: {
      ...initial,
      type: 'CONSISTENCY',
      distanceKm: '',
      sessionsPerWeek: '7',
      measurementWindow: 'WEEK',
    },
    feasibilityContext: { ...unknownFeasibilityContext, background: 'new_runner' },
  },
}
