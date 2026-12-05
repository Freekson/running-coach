import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { SegmentedControl } from '.'

const meta = {
  title: 'UI/SegmentedControl',
  component: SegmentedControl,
  args: {
    label: 'Calendar view',
    value: 'week',
    options: [
      { value: 'week', label: 'Week' },
      { value: 'month', label: 'Month' },
    ],
    onChange: () => {},
  },
  render: function Example(args) {
    const [value, setValue] = useState(args.value)
    return <SegmentedControl {...args} value={value} onChange={setValue} />
  },
} satisfies Meta<typeof SegmentedControl>
export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const Month: Story = { args: { value: 'month' } }
export const Disabled: Story = { args: { disabled: true } }
