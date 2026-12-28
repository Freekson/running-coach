import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ComponentProps } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { RevisionPublication } from './revision-publication'
import { publicationPreviewFixture as preview } from './revision-publication.fixtures'
import { RefreshChanges } from './new/plan-review'
import { ToastProvider } from '@/components/ui/Toast'

const args: ComponentProps<typeof RevisionPublication> = {
  planId: preview.planId,
  revisionId: preview.revisionId,
  onPreview: async () => ({ success: true, value: preview }),
  onSend: async (input) => ({
    success: true,
    value: {
      id: '00000000-0000-4000-8000-000000000800',
      localWorkoutId: input.workoutId,
      approvedRevisionId: preview.revisionId,
      publishRevision: 2,
      operation: 'UPDATE',
      status: 'SUCCESS',
      remoteEventId: 1,
      attemptCount: 1,
      errorCode: null,
      publishedAt: '2026-11-15T03:00:00Z',
      garminConnect: 'UNVERIFIED',
      watch: 'UNVERIFIED',
    },
  }),
}
const meta = {
  title: 'Training/Plan publication',
  component: RevisionPublication,
  args,
  decorators: [
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
} satisfies Meta<typeof RevisionPublication>
export default meta
type Story = StoryObj<typeof meta>
export const PrimaryAction: Story = {
  args: { primaryAction: true, initialPreview: preview },
}
export const AssessmentReview: Story = {
  args: {
    assessment: true,
    primaryAction: true,
    beforeReview: async () => ({ success: true }),
    initialPreview: {
      ...preview,
      workouts: [preview.workouts[0]],
      changes: [preview.changes[0]],
    },
    onPreview: async () => ({
      success: true,
      value: { ...preview, workouts: [preview.workouts[0]], changes: [preview.changes[0]] },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Publish workout|Review changes/ }))
    await expect(canvas.getByRole('dialog', { name: 'Publish assessment' })).toBeInTheDocument()
  },
}
export const ReviewAndConfirm: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Review & publish/ }))
    const review = within(canvas.getByRole('dialog', { name: 'Publish to Intervals.icu' }))
    await expect(review.getByRole('heading', { name: 'Removals (1)' })).toBeVisible()
    await expect(review.getByRole('button', { name: /^Remove / })).toBeEnabled()
    await expect(review.getByRole('button', { name: 'Publish 3 changes' })).toBeEnabled()
  },
}
export const PaceSettingsConsent: Story = {
  args: {
    onPreview: async () => ({
      success: true,
      value: {
        ...preview,
        changes: preview.changes.filter((change) => change.operation === 'CREATE'),
      },
    }),
    onSend: async (input) =>
      input.paceConsent
        ? args.onSend(input)
        : {
            success: false,
            error: 'Confirm the missing Run settings before publishing.',
            paceConfirmation: {
              token: 'a'.repeat(64),
              expiresAt: Date.now() + 300_000,
              fields: ['threshold_pace', 'pace_zones', 'pace_zone_names'],
            },
          },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Review & publish/ }))
    await userEvent.click(await canvas.findByRole('button', { name: 'Publish 1 change' }))
    await expect(
      canvas.getByRole('dialog', { name: 'Allow missing Run pace settings?' }),
    ).toBeInTheDocument()
  },
}
export const Published: Story = {
  args: {
    onPreview: async () => ({
      success: true,
      value: {
        ...preview,
        changes: [],
        workouts: preview.workouts.map((workout) => ({
          ...workout,
          status: 'SUCCESS',
          fromEarlierRevision: false,
        })),
      },
    }),
  },
}
export const RetryPendingChanges: Story = {
  args: {
    onPreview: async () => ({
      success: true,
      value: {
        ...preview,
        workouts: preview.workouts.map((workout, index) => ({
          ...workout,
          status: index === 0 ? 'PENDING' : 'FAILED',
          errorCode: index === 0 ? null : 'PERMISSION_REQUIRED',
        })),
        changes: preview.changes.map((change, index) => ({
          ...change,
          status: index === 0 ? 'PENDING' : 'FAILED',
        })),
      },
    }),
  },
}
export const UnknownRemoteBaseline: Story = {
  args: {
    onPreview: async () => ({
      success: true,
      value: {
        ...preview,
        changes: [
          {
            ...preview.changes[1],
            before: null,
            baselineStatus: 'unknown',
            remoteStateUncertain: true,
            recovery: { publicationId: '00000000-0000-4000-8000-000000000800', publishRevision: 2 },
          },
        ],
      },
    }),
  },
}
export const ProtectedWorkoutRecovery: Story = {
  args: {
    onPreview: async () => ({
      success: true,
      value: {
        ...preview,
        changes: [
          {
            ...preview.changes[0],
            status: 'FAILED',
            recoveryOnly: true,
            recovery: { publicationId: '00000000-0000-4000-8000-000000000800', publishRevision: 1 },
          },
        ],
      },
    }),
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
}
export const Conflict: Story = {
  args: {
    onSend: async () => ({
      success: false,
      error:
        'The approved revision changed. Reload saved revisions and review the current changes.',
    }),
  },
}
export const UnsupportedWorkout: Story = {
  args: {
    onPreview: async () => ({
      success: true,
      value: {
        ...preview,
        changes: [
          {
            ...preview.changes[1],
            after: {
              ...preview.changes[1].after,
              definition: {
                ...preview.changes[1].after.definition,
                steps: [
                  {
                    type: 'step',
                    termination: { type: 'time', durationSeconds: 1800 },
                    target: { type: 'heartRate', minBpm: 130, maxBpm: 140 },
                  },
                ],
              },
            },
          },
        ],
      },
    }),
    onSend: async () => ({
      success: false,
      error:
        'This workout cannot be published to Intervals.icu. Absolute BPM is not supported by this text adapter. Use an explicitly reviewed pace/free workout or wait for verified absolute-HR delivery; BPM is never converted to zones or percentages. Your approved local revision is preserved. Refresh and explicitly approve a compatible workout before publishing again.',
    }),
  },
}
export const SportOnlyChange: Story = {
  render: () => {
    const workout = preview.changes[1].after
    return (
      <RefreshChanges
        changes={[
          {
            workoutId: workout.workoutId,
            kind: 'changed',
            before: { ...workout, definition: { ...workout.definition, sport: 'RUNNING' } },
            after: { ...workout, definition: { ...workout.definition, sport: 'CYCLING' } },
          },
        ]}
      />
    )
  },
}
