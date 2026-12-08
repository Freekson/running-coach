import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { Card } from '@/components/ui/Card'
import { TrainingPhases } from './training-phases'
import { trainingPhasesFixture } from './training-phases.fixtures'
import styles from './new/plan-wizard.module.scss'

const meta = {
  title: 'Training/Training phases',
  component: TrainingPhases,
  args: {
    phases: trainingPhasesFixture,
    today: '2026-12-07',
    headingId: 'training-phases-heading',
  },
  decorators: [
    (Story) => (
      <div className={styles.screen}>
        <Card as="section" className={styles.stack}>
          <Story />
        </Card>
      </div>
    ),
  ],
} satisfies Meta<typeof TrainingPhases>
export default meta
type Story = StoryObj<typeof meta>
export const CurrentPhase: Story = {}
export const FuturePlan: Story = { args: { today: '2026-12-06' } }
export const ReadOnly: Story = { args: { today: undefined } }
export const AdaptiveEstimates: Story = {
  args: {
    phases: [
      {
        label: 'Build sustainable training',
        notes: 'Review after the next detailed block.',
        estimatedDuration: { minWeeks: 4, maxWeeks: 8 },
        readinessCriteria: 'Complete comfortable sessions consistently.',
      },
      {
        label: 'Progress toward the outcome',
        notes: '',
        estimatedDuration: null,
        readinessCriteria: 'Reassess from later recorded activity and feedback.',
      },
    ],
  },
}
export const WithoutNotes: Story = {
  args: { phases: [{ ...trainingPhasesFixture[0], notes: '' }] },
}
export const LongTitle: Story = {
  args: {
    phases: trainingPhasesFixture.map((phase, index) =>
      index === 0
        ? {
            ...phase,
            label:
              'Assessment and gradual return with a longer explanation of the first training phase',
          }
        : phase,
    ),
  },
}
export const Narrow: Story = {
  ...LongTitle,
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
export const Enlarged: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 375, maxWidth: '100%', fontSize: '200%' }}>
        <Story />
      </div>
    ),
  ],
}
export const ExpandPhase: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const first = canvas.getByText('Assessment and gradual return').closest('details')!
    const next = canvas.getByText('Aerobic foundation').closest('details')!
    await expect(first).toHaveAttribute('open')
    await expect(next).not.toHaveAttribute('open')
    await userEvent.click(next.querySelector('summary')!)
    await expect(next).toHaveAttribute('open')
    await expect(
      canvas.getByText('Review the planned weekly routine and recorded sessions.'),
    ).toBeVisible()
    await userEvent.click(next.querySelector('summary')!)
    await expect(next).not.toHaveAttribute('open')
  },
}
