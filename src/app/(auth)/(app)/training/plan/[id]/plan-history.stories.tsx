import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { PlanHistoryScreen, type PlanHistoryData } from './plan-history-screen'
import { historyFixture, historicalFixture, oldVersionId } from './plan-history.fixtures'

function BrowsableHistory() {
  const [data, setData] = useState<PlanHistoryData>(historyFixture)
  return (
    <PlanHistoryScreen
      data={data}
      onSelectVersion={(id) => setData(id === oldVersionId ? historicalFixture : historyFixture)}
    />
  )
}
const meta = {
  title: 'Training/Plan history',
  component: PlanHistoryScreen,
  args: { data: historyFixture, onSelectVersion: fn() },
} satisfies Meta<typeof PlanHistoryScreen>
export default meta
type Story = StoryObj<typeof meta>
export const Current: Story = {}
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
export const VersionSelection: Story = {
  render: () => <BrowsableHistory />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Plan version/ }))
    await userEvent.keyboard('{End}{Enter}')
    await expect(canvas.getByText('Historical version')).toBeVisible()
    await expect(
      canvas.getByRole('button', { name: 'View Earlier saved easy run details' }),
    ).toBeVisible()
  },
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
