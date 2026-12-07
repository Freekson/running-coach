import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { InfoTooltip } from '.'

const meta = {
  title: 'UI/InfoTooltip',
  component: InfoTooltip,
  args: {
    label: 'About duration',
    children:
      'Complete your weekly target for this many consecutive weeks. Measurement begins on the first Monday on or after goal creation.',
  },
} satisfies Meta<typeof InfoTooltip>
export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const Keyboard: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    canvas.getByRole('button', { name: 'About duration' }).focus()
    await expect(canvas.getByRole('tooltip')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(canvas.queryByRole('tooltip')).not.toBeInTheDocument()
  },
}
