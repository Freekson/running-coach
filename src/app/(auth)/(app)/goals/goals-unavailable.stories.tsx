import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { GoalsUnavailable } from './goals-unavailable'

const meta = {
  title: 'Goals/Unavailable',
  component: GoalsUnavailable,
} satisfies Meta<typeof GoalsUnavailable>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
