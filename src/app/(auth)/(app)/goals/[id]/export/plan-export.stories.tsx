import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ComponentProps } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { ToastProvider } from '@/components/ui/Toast'
import { defaultExportConsent } from '@/lib/plan-export'
import { PlanExportScreen } from './plan-export'

const unavailablePreview: ComponentProps<typeof PlanExportScreen>['onPreview'] = async () => ({
  success: false,
  error: 'Story: preview unavailable. No request has been saved.',
})

const meta = {
  decorators: [
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
  title: 'Training/Plan Wizard/Export',
  component: PlanExportScreen,
  args: {
    stage: 'exchange',
    goalId: '00000000-0000-4000-8000-000000000001',
    goalName: 'First trail event',
    initialSetup: {
      goalName: 'First trail event',
      goalDate: '2027-01-31',
      draftId: '00000000-0000-4000-8000-000000000002',
      version: 0,
      measurementSystem: 'METRIC',
      today: '2026-11-16',
      constraints: {
        sessionsPerWeek: 3,
        availableWeekdays: [1, 3, 6],
        maxSessionMinutes: 60,
        startDate: null,
        timezone: 'Asia/Tokyo',
      },
    },
    onOpen: async () => ({ success: false, error: 'Story: request unavailable.' }),
    onPreview: unavailablePreview,
    onValidate: async () => ({ success: true, value: null }),
    onSchedule: async () => ({ success: false, error: 'Story: schedule unavailable.' }),
  },
} satisfies Meta<typeof PlanExportScreen>
export default meta
type Story = StoryObj<typeof meta>
export const PrivacyChoices: Story = {}
export const PrivacyGuidance: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    canvas.getByRole('button', { name: 'About optional health data' }).focus()
    await expect(canvas.getByRole('tooltip')).toHaveTextContent(
      'Excluded unless you opt in. Only available saved information is shared.',
    )
    await userEvent.keyboard('{Escape}')
    await expect(canvas.queryByRole('tooltip')).not.toBeInTheDocument()
  },
}
export const SameDayStart: Story = {
  args: {
    initialSetup: {
      ...meta.args.initialSetup,
      mode: 'initial',
      today: '2026-12-06',
      goalDate: '2026-12-19',
      constraints: { ...meta.args.initialSetup.constraints, startDate: '2026-12-06' },
    },
    initialState: {
      start: '2026-12-06',
      length: '14',
      consent: defaultExportConsent,
      background: { experience: 'new_runner', firstWorkoutEver: null },
      race: { date: '', distance: '', seconds: '', kind: 'race' },
    },
    onPreview: async () => ({
      success: true,
      value: {
        requestId: 'synthetic-same-day',
        json: '{}',
        prompt: 'Synthetic same-day request',
        bytes: 2,
      },
    }),
  },
}
export const RestoredCoreDefaults: Story = {
  args: {
    initialState: {
      consent: {
        ...defaultExportConsent,
        recordedActivityMetrics: false,
        activityHeartRate: false,
        recordedLaps: false,
        athleteReport: false,
      },
      background: { experience: 'returning_runner', firstWorkoutEver: null },
      start: '2026-11-17',
      length: '28',
      race: { date: '', distance: '', seconds: '', kind: 'race' },
    },
  },
}
export const FirstUse: Story = { args: { initialSetup: undefined } }
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
