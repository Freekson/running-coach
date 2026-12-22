import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { PlanPurposeChoice } from './plan-purpose-choice'

const meta = {
  title: 'Training/Plan purpose',
  component: PlanPurposeChoice,
  args: { onChoose: () => {} },
} satisfies Meta<typeof PlanPurposeChoice>

export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const Mobile: Story = {
  globals: { viewport: { value: 'mobile1', isRotated: false } },
}
