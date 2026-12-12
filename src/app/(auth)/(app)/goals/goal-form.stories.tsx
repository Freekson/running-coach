import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { GoalForm } from './goal-form'
import { unknownFeasibilityContext } from '@/lib/goal-feasibility.fixtures'
import type { GoalFields } from './goal-view'
import { expect, within } from 'storybook/test'

const initial: GoalFields = {
  name: 'Synthetic marathon goal',
  type: 'COMPLETION',
  distanceKm: '42.195',
  targetTime: '',
  durationWeeks: '8',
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
export const LegacyPerformanceNeedsTarget: Story = {
  args: { initial: { ...initial, type: 'PERFORMANCE', distanceKm: '5', targetTime: '' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByLabelText('Target time')).toBeRequired()
    await expect(canvas.getByLabelText('Target time')).toHaveValue('')
  },
}
export const BlockedPerformance: Story = {
  args: {
    initial: {
      ...initial,
      type: 'PERFORMANCE',
      distanceKm: '5',
      targetTime: '00:10:00',
      durationWeeks: '8',
    },
    feasibilityContext: { ...unknownFeasibilityContext, background: 'currently_training' },
  },
}
export const StagedNoviceGoal: Story = {
  args: { feasibilityContext: { ...unknownFeasibilityContext, background: 'new_runner' } },
}
export const CautionWithoutDeadline: Story = {
  args: {
    initial: { ...initial, durationWeeks: '8' },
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
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const runs = canvas.getByLabelText('Runs per week')
    const duration = canvas.getByLabelText('Duration (weeks)')
    const runsLabel = canvas.getByText('Runs per week')
    const durationLabel = canvas.getByText('Duration (weeks)')
    await expect(
      Math.abs(runsLabel.getBoundingClientRect().top - durationLabel.getBoundingClientRect().top),
    ).toBeLessThan(1)
    await expect(
      Math.abs(runs.getBoundingClientRect().top - duration.getBoundingClientRect().top),
    ).toBeLessThan(1)
    await expect(
      Math.abs(runs.getBoundingClientRect().height - duration.getBoundingClientRect().height),
    ).toBeLessThan(1)
    await expect(canvas.queryByRole('tooltip')).not.toBeInTheDocument()
    const tooltipTrigger = canvas.getByRole('button', { name: 'About consistency duration' })
    tooltipTrigger.focus()
    await expect(canvas.getByRole('tooltip')).toHaveTextContent(
      'Number of consecutive weeks to meet your weekly running target.',
    )
  },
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
