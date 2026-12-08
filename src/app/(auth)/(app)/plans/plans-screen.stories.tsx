import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { PlansOverview } from '@/lib/plans-overview'
import { ToastProvider } from '@/components/ui/Toast'
import { PlansScreen } from './plans-screen'

const data: PlansOverview = {
  plans: [
    {
      id: 'plan',
      goalId: 'goal',
      goalName: 'First comfortable 10 km',
      archived: false,
      status: 'ACTIVE',
      endedAt: null,
      revisionId: 'revision',
      cleanup: 'kept',
      publication: 'unsent',
      nextSession: null,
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
      version: 0,
      resumable: true,
      recoveryJson: '{}',
    },
  ],
}
const meta = {
  title: 'Training/Plans',
  component: PlansScreen,
  decorators: [
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
  args: {
    data,
    actions: {
      onDelete: fn(async () => ({ success: true as const })),
      onEnd: fn(async () => ({ success: true as const })),
      onCleanup: fn(async () => ({ success: true as const })),
    },
  },
} satisfies Meta<typeof PlansScreen>
export default meta
type Story = StoryObj<typeof meta>
export const SavedPlans: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.queryByRole('button', { name: /Complete plan/i })).not.toBeInTheDocument()
    await expect(
      canvas.getByRole('button', { name: 'Cancel plan for First comfortable 10 km' }),
    ).toBeInTheDocument()
    canvas.getByRole('link', { name: 'Create plan' }).focus()
    await userEvent.tab()
    await userEvent.tab()
    await expect(canvas.getByRole('link', { name: 'Goal: First comfortable 10 km' })).toHaveFocus()
  },
}
export const Empty: Story = { args: { data: { plans: [], drafts: [] } } }
export const Loading: Story = { args: { loading: true } }
export const Unavailable: Story = { args: { data: undefined } }
export const Recovery: Story = {
  args: { data: { plans: [], drafts: [{ ...data.drafts[0], resumable: false }] } },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('radio', { name: 'Drafts' }))
  },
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

export const PastPlans: Story = {
  args: {
    data: {
      plans: [
        {
          ...data.plans[0],
          id: 'completed',
          goalName: 'All workouts completed',
          status: 'COMPLETED',
          endedAt: '2026-12-05T23:30:00Z',
        },
        {
          ...data.plans[0],
          id: 'canceled',
          goalName: 'Canceled plan needing remote cleanup',
          status: 'CANCELED',
          endedAt: '2026-12-06T00:15:00Z',
          cleanup: 'pending',
        },
        {
          ...data.plans[0],
          id: 'completed-published',
          goalName: 'Goal achieved before the published block ended',
          status: 'COMPLETED',
          publication: 'sent',
          cleanup: 'kept',
          endedAt: '2026-12-05T12:00:00Z',
        },
      ],
      drafts: [],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('radio', { name: 'Past' }))
    await expect(canvas.queryByRole('link', { name: 'Update plan' })).not.toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: 'Retry remote cleanup' })).toBeVisible()
    await expect(
      canvas.getByRole('button', { name: 'Remove future workouts from Intervals.icu' }),
    ).toBeVisible()
  },
}
export const CancelConfirmation: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /^Cancel plan for/ }))
    const dialog = within(canvas.getByRole('dialog'))
    await expect(dialog.getByRole('checkbox')).not.toBeChecked()
    await expect(dialog.getByRole('button', { name: 'Keep plan' })).toBeVisible()
  },
}

export const ThreeActivePlans: Story = {
  args: {
    data: {
      plans: [
        {
          ...data.plans[0],
          id: 'consistency',
          goalName: 'Run 3 times per week',
          goalType: 'CONSISTENCY',
          nextSession: { name: 'Easy run-walk assessment', date: '2026-12-07' },
        },
        {
          ...data.plans[0],
          id: 'completion',
          goalName: 'Complete a 10 km run',
          goalType: 'COMPLETION',
        },
        {
          ...data.plans[0],
          id: 'performance',
          goalName: 'Improve my 5 km pace',
          goalType: 'PERFORMANCE',
        },
      ],
      drafts: data.drafts,
    },
  },
}
export const DraftRows: Story = {
  args: {
    data: {
      plans: [],
      drafts: [
        {
          ...data.drafts[0],
          id: 'draft-one',
          goalName: 'Complete a 10 km run',
          goalType: 'COMPLETION',
        },
        {
          ...data.drafts[0],
          id: 'draft-two',
          goalName: 'Run 3 times per week',
          goalType: 'CONSISTENCY',
        },
        {
          ...data.drafts[0],
          id: 'draft-three',
          goalName: 'Improve my 5 km pace',
          goalType: 'PERFORMANCE',
        },
      ],
    },
  },
  play: Recovery.play,
}
