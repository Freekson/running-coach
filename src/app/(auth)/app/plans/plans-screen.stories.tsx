import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { PlansScreen } from './plans-screen'

const data = {
  plans: [
    {
      id: 'plan',
      goalId: 'goal',
      goalName: 'First comfortable 10 km',
      archived: false,
      revisionNumber: 2,
      detailWindow: { startDate: '2026-12-07', endDate: '2027-01-03' },
    },
  ],
  drafts: [
    {
      id: 'draft',
      goalId: 'goal',
      goalName: 'First comfortable 10 km',
      planId: 'plan',
      state: 'DRAFT',
      resumable: true,
      recoveryJson: '{}',
    },
  ],
}
const meta = { title: 'Training/Plans', component: PlansScreen, args: { data } } satisfies Meta<
  typeof PlansScreen
>
export default meta
type Story = StoryObj<typeof meta>
export const SavedPlans: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    canvas.getByRole('link', { name: 'Create plan' }).focus()
    await userEvent.tab()
    await expect(canvas.getByRole('link', { name: 'Goal: First comfortable 10 km' })).toHaveFocus()
  },
}
export const Empty: Story = { args: { data: { plans: [], drafts: [] } } }
export const Loading: Story = { args: { loading: true } }
export const Unavailable: Story = { args: { data: undefined } }
export const Recovery: Story = {
  args: { data: { plans: [], drafts: [{ ...data.drafts[0], resumable: false }] } },
}
export const Narrow: Story = {
  play: async ({ canvasElement }) => {
    const main = canvasElement.querySelector('main')!
    await expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth)
    for (const card of main.querySelectorAll('article'))
      await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth)
  },
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
export const Zoomed: Story = {
  play: Narrow.play,
  decorators: [
    (Story) => (
      <div style={{ width: 375, maxWidth: '100%', fontSize: '200%' }}>
        <Story />
      </div>
    ),
  ],
}
