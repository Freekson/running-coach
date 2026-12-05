import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { CalendarSkeleton } from './calendar-skeleton'

const meta = {
  title: 'Training/Calendar skeleton',
  component: CalendarSkeleton,
} satisfies Meta<typeof CalendarSkeleton>
export default meta
type Story = StoryObj<typeof meta>
export const Week: Story = {}
export const Month: Story = { args: { view: 'month' } }
export const SixWeekMonth: Story = { args: { view: 'month', dayCount: 42 } }
export const Mobile: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
