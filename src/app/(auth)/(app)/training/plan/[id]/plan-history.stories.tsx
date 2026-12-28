import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { ToastProvider } from '@/components/ui/Toast'
import { PlanHistoryScreen } from './plan-history-screen'
import { historyFixture, historicalFixture } from './plan-history.fixtures'
import { RevisionPublication } from '../revision-publication'
import { publicationPreviewFixture } from '../revision-publication.fixtures'

const preview = {
  ...publicationPreviewFixture,
  workouts: [{ ...publicationPreviewFixture.workouts[0], status: null, unavailableReason: null }],
  changes: [
    { ...publicationPreviewFixture.changes[0], operation: 'CREATE' as const, status: null },
  ],
}
const publication = (
  <RevisionPublication
    planId={historyFixture.planId}
    revisionId={historyFixture.revision.id}
    initialPreview={preview}
    primaryAction
    onPreview={async () => ({ success: true, value: preview })}
    onSend={async () => ({ success: false, error: 'Publication is disabled in this preview.' })}
  />
)

const meta = {
  title: 'Training/Training plan',
  component: PlanHistoryScreen,
  args: { data: historyFixture, publication },
  decorators: [
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
} satisfies Meta<typeof PlanHistoryScreen>
export default meta
type Story = StoryObj<typeof meta>
export const Current: Story = {}
export const ReviewPublication: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'Publish workouts' }))
    await expect(canvas.getByRole('dialog', { name: 'Publish to Intervals.icu' })).toBeVisible()
  },
}
export const Adaptive: Story = {
  args: {
    data: {
      ...historyFixture,
      revision: {
        ...historyFixture.revision,
        macroPlan: {
          startDate: '2026-11-16',
          strategy: 'Reassess after the next detailed block.',
          estimatedHorizon: { minWeeks: 12, maxWeeks: 18 },
          confidence: 'low',
          unknowns: ['Readiness estimates may change after more activity.'],
          phases: [
            {
              label: 'Build sustainable training',
              notes: 'Easy running with recovery.',
              estimatedDuration: { minWeeks: 4, maxWeeks: 8 },
              readinessCriteria: 'Comfortable consistent sessions.',
            },
          ],
        },
      },
    },
  },
}
export const Historical: Story = { args: { data: historicalFixture } }
export const ReadOnlyPlan: Story = { args: { data: { ...historyFixture, canUpdate: false } } }
export const CompletedPlan: Story = {
  args: { data: { ...historyFixture, canUpdate: false, outcome: 'Completed' } },
}
export const CanceledPlan: Story = {
  args: { data: { ...historyFixture, canUpdate: false, outcome: 'Canceled' } },
}
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const main = canvasElement.querySelector('main')!
    await expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth)
  },
}
export const EnlargedText: Story = {
  ...Narrow,
  decorators: [
    (Story) => (
      <div style={{ width: 375, maxWidth: '100%', fontSize: '200%' }}>
        <Story />
      </div>
    ),
  ],
}
