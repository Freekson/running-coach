import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { UpdatePlanSelection } from './update-plan-selection'
import { refreshChoice } from './plan-refresh.fixtures'

const meta = {
  title: 'Training/Update plan',
  component: UpdatePlanSelection,
  args: { plans: [refreshChoice] },
} satisfies Meta<typeof UpdatePlanSelection>
export default meta
type Story = StoryObj<typeof meta>
export const ChoosePlan: Story = {}
export const Selected: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Training plan/ }))
    await userEvent.keyboard('{End}{Enter}')
    await expect(canvas.getByRole('link', { name: 'Update plan' })).toHaveAttribute(
      'href',
      `/app/training/plan/refresh?planId=${refreshChoice.id}`,
    )
  },
}
export const Empty: Story = { args: { plans: [] } }
export const Unavailable: Story = { args: { plans: undefined } }
export const MissingPlan: Story = { args: { unavailable: true } }
export const Narrow: Story = {
  ...Selected,
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
