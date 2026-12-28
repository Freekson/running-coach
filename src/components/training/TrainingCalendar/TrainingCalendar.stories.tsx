import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { ReadOnlyTrainingCalendar } from './read-only-calendar'
import { calendarWorkouts, calendarWindow } from './TrainingCalendar.fixtures'

const meta = {
  title: 'Training/Schedule calendar',
  component: ReadOnlyTrainingCalendar,
  args: {
    workouts: calendarWorkouts,
    detailWindow: calendarWindow,
    timezone: 'Asia/Tokyo',
    today: '2026-12-31',
  },
} satisfies Meta<typeof ReadOnlyTrainingCalendar>
export default meta
type Story = StoryObj<typeof meta>
export const SavedRevision: Story = {}
export const WithPauseHistory: Story = {
  args: { pauses: [{ startDate: '2026-12-29', endDate: '2026-12-30' }] },
}
export const Proposed: Story = { args: { proposed: true } }
export const Canceled: Story = {
  args: { workouts: calendarWorkouts.map((w) => ({ ...w, cancelled: true })) },
}
export const Skipped: Story = {
  args: {
    workouts: calendarWorkouts.map((workout) => ({ ...workout, skipped: true, cancelled: true })),
  },
}
export const Empty: Story = { args: { workouts: [] } }
export const DistanceSession: Story = {
  args: {
    workouts: [
      {
        workoutId: 'distance',
        scheduledDate: '2026-12-31',
        definition: {
          schemaVersion: 1,
          name: 'Easy 5 km',
          sport: 'RUNNING',
          steps: [
            {
              type: 'step',
              termination: { type: 'distance', distanceMeters: 5000 },
              target: { type: 'free' },
            },
          ],
        },
      },
    ],
  },
}
export const OpenEndedSession: Story = {
  args: {
    workouts: [
      {
        workoutId: 'open',
        scheduledDate: '2026-12-31',
        definition: {
          schemaVersion: 1,
          name: 'Easy session',
          sport: 'RUNNING',
          steps: [{ type: 'step', termination: { type: 'lap' }, target: { type: 'free' } }],
        },
      },
    ],
  },
}
export const ManySessions: Story = {
  args: {
    workouts: Array.from({ length: 5 }, (_, i) => ({
      ...calendarWorkouts[0],
      workoutId: `multi-${i}`,
      definition: { ...calendarWorkouts[0].definition, name: `Session ${i + 1}` },
    })),
  },
}
export const Mobile: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const group = canvas.getByRole('radiogroup', { name: 'Calendar view' })
    const week = canvas.getByRole('radio', { name: 'Week' })
    const month = canvas.getByRole('radio', { name: 'Month' })

    await expect(week.getBoundingClientRect().top).toBe(month.getBoundingClientRect().top)
    await expect(week.getBoundingClientRect().right).toBeLessThanOrEqual(
      month.getBoundingClientRect().left,
    )
    await expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth)
    await userEvent.click(month)
    await expect(month).toHaveAttribute('aria-checked', 'true')
  },
}
