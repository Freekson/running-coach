import { useState } from 'react'
import { calendarRange } from '@/lib/training-calendar'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { ToastProvider } from '@/components/ui/Toast'
import type { RescheduleResult } from '@/lib/training-calendar'
import { CalendarLoading } from './calendar-loading'
import { calendarFixture } from './calendar.fixtures'
import { TrainingCalendar } from './training-calendar'

const meta = {
  title: 'Training/Calendar',
  component: TrainingCalendar,
  decorators: [
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
  render: function CalendarStory(args) {
    const [navigation, setNavigation] = useState({ date: args.data.date, view: args.data.view })
    const allDays = calendarFixture('month').days
    return (
      <TrainingCalendar
        {...args}
        onNavigate={setNavigation}
        data={{
          ...args.data,
          ...navigation,
          days: calendarRange(navigation.date, navigation.view).dates.map(
            (date) =>
              args.data.days.find((day) => day.date === date) ??
              allDays.find((day) => day.date === date) ?? {
                date,
                workouts: [],
                activities: [],
                rest: false,
              },
          ),
        }}
      />
    )
  },
  args: {
    onNavigate: () => {},
    data: calendarFixture(),
    onReschedule: async (): Promise<RescheduleResult> => ({ success: true }),
    onSkip: async () => ({ success: true as const, providerCancellationRequired: false }),
    onReload: () => {},
  },
} satisfies Meta<typeof TrainingCalendar>
export default meta
type Story = StoryObj<typeof meta>
export const Week: Story = {}
export const Month: Story = { args: { data: calendarFixture('month') } }
export const PausedPlan: Story = {
  args: {
    data: {
      ...calendarFixture('month'),
      pausedPlanId: 'paused-plan',
      pauses: [{ startDate: '2026-11-10', endDate: null }],
      days: calendarFixture('month').days.map((day) => ({
        ...day,
        workouts: day.workouts.filter(
          (workout) => day.date < '2026-11-10' || workout.status === 'completed',
        ),
      })),
    },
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
}
export const NoPlan: Story = {
  args: {
    data: {
      ...calendarFixture(),
      hasPlan: false,
      days: calendarFixture().days.map((d) => ({ ...d, rest: false, workouts: [] })),
    },
  },
}
export const SparseHistory: Story = {
  args: {
    data: {
      ...calendarFixture(),
      days: calendarFixture().days.map((d) => ({
        ...d,
        rest: false,
        workouts: [],
        activities: [],
      })),
    },
  },
}
export const Conflict: Story = {
  args: {
    onReschedule: async () => ({
      success: false,
      code: 'conflict',
      error: 'The plan changed. Reload the calendar before moving this session.',
    }),
  },
}
export const Refreshing: Story = { args: { refreshing: true } }
export const RefreshingMonth: Story = { args: { data: calendarFixture('month'), refreshing: true } }
export const LockedWorkout: Story = {
  args: {
    data: {
      ...calendarFixture(),
      days: calendarFixture().days.map((day) => ({
        ...day,
        workouts: day.workouts.map((workout) =>
          workout.name === 'Easy run' ? { ...workout, locked: true, editable: false } : workout,
        ),
      })),
    },
  },
}
export const Unavailable: Story = {
  args: {
    onReschedule: async () => ({
      success: false,
      code: 'unavailable',
      error: 'The session could not be moved. Please try again.',
    }),
  },
}
export const Loading: Story = { render: () => <CalendarLoading /> }
export const LoadingMonth: Story = { render: () => <CalendarLoading view="month" dayCount={42} /> }

const intervals = calendarFixture()
intervals.days = intervals.days.map((day) => ({
  ...day,
  workouts: day.workouts.map((workout) =>
    workout.name !== 'Easy run'
      ? workout
      : {
          ...workout,
          name: 'Extended easy intervals',
          definition: {
            schemaVersion: 1,
            name: 'Extended easy intervals',
            sport: 'RUNNING',
            steps: [
              {
                type: 'step',
                name: 'Warm-up walk',
                termination: { type: 'time', durationSeconds: 300 },
                target: { type: 'free' },
              },
              {
                type: 'repeat',
                count: 3,
                steps: [
                  {
                    type: 'step',
                    name: 'Easy jog',
                    termination: { type: 'time', durationSeconds: 240 },
                    target: { type: 'free' },
                  },
                  {
                    type: 'step',
                    name: 'Walking recovery',
                    termination: { type: 'time', durationSeconds: 60 },
                    target: { type: 'free' },
                  },
                ],
              },
              {
                type: 'step',
                name: 'Cool-down walk',
                termination: { type: 'time', durationSeconds: 300 },
                target: { type: 'free' },
              },
            ],
          },
        },
  ),
}))
export const IntervalWorkout: Story = { args: { data: intervals } }
export const CancellationPending: Story = {
  args: {
    data: {
      ...intervals,
      days: intervals.days.map((day) => ({
        ...day,
        workouts: day.workouts.map((workout) =>
          workout.name === 'Extended easy intervals'
            ? { ...workout, status: 'skipped', editable: false, providerCancellationRequired: true }
            : workout,
        ),
      })),
    },
  },
}

const delayed = calendarFixture()
const completedId = delayed.days
  .flatMap((day) => day.workouts)
  .find((w) => w.name === 'Easy run')!.id
delayed.days = delayed.days.map((day) => ({
  ...day,
  workouts: day.workouts.map((w) =>
    w.id === completedId
      ? {
          ...w,
          status: 'completed',
          locked: true,
          editable: false,
          activity: { id: 'delayed-run', title: 'Delayed easy run' },
        }
      : w,
  ),
  rest: day.date === '2026-11-15' ? false : day.rest,
  activities:
    day.date === '2026-11-15'
      ? [
          {
            id: 'delayed-run',
            title: 'Delayed easy run',
            date: day.date,
            timezone: 'America/New_York',
            linkedWorkoutId: completedId,
          },
        ]
      : day.activities,
}))
export const DelayedLinkedActivity: Story = { args: { data: delayed } }
