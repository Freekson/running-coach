import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { TrainingPlanActions } from './training-plan-actions'

const meta = {
  title: 'Training/Plan actions',
  component: TrainingPlanActions,
} satisfies Meta<typeof TrainingPlanActions>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 272, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
