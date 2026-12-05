import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { Checkbox } from '.'

const meta = {
  title: 'UI/Checkbox',
  component: Checkbox,
  args: { label: 'Include recovery context', hint: 'Sleep, HRV and resting heart rate.' },
} satisfies Meta<typeof Checkbox>
export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const Checked: Story = { args: { defaultChecked: true } }
export const Disabled: Story = { args: { disabled: true } }
export const DisabledChecked: Story = { args: { disabled: true, defaultChecked: true } }
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 240, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
  args: { label: 'Include my pain, fatigue and recovery limitations' },
}
