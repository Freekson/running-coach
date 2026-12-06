import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, within } from 'storybook/test'
import { BackLink, BackButton } from '.'
const meta = {
  title: 'UI/BackLink',
  component: BackLink,
  args: { href: '/app/plans', children: 'Back to Plans' },
} satisfies Meta<typeof BackLink>
export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const Disabled: Story = {
  args: { disabled: true },
  play: async ({ canvasElement }) => {
    const link = within(canvasElement).getByRole('link', { name: 'Back to Plans' })
    await expect(link).toHaveAttribute('aria-disabled', 'true')
    await expect(link).not.toHaveAttribute('href')
  },
}
export const WorkflowStep: Story = {
  render: () => <BackButton onClick={fn()}>Back to Goal &amp; Schedule</BackButton>,
}
export const DisabledStep: Story = {
  render: () => <BackButton disabled>Back to ChatGPT</BackButton>,
}
export const LongLabel: Story = {
  args: { children: 'Back to training history and recorded activity details' },
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
export const KeyboardFocus: Story = {
  play: async ({ canvasElement }) => {
    const link = within(canvasElement).getByRole('link', { name: 'Back to Plans' })
    link.focus()
    await expect(link).toHaveFocus()
  },
}
