import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { PlansOverview } from '@/lib/plans-overview'
import { unavailableGarminSyncState } from '@/lib/garmin-sync-state'
import { ToastProvider } from '@/components/ui/Toast'
import { PlansScreen } from './plans-screen'
import { publicationPreviewFixture } from '../training/plan/revision-publication.fixtures'
import { calendarDefinition } from '@/components/training/TrainingCalendar/TrainingCalendar.fixtures'

function nextWorkout(name: string, date: string) {
  return {
    id: 'next-workout',
    name,
    date,
    timezone: 'Asia/Tokyo',
    definition: { ...calendarDefinition, name },
  }
}

const data: PlansOverview = {
  assessments: [],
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
      nextSession: nextWorkout('Easy run', '2026-12-20'),
      progress: { completed: 3, total: 12 },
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
    trainingSync: { ...unavailableGarminSyncState, status: 'IDLE' },
    publicationActions: {
      onPreview: fn(async () => ({ success: true as const, value: publicationPreviewFixture })),
      onSend: fn(async () => ({
        success: false as const,
        error: 'Publication unavailable in this preview.',
      })),
    },
    actions: {
      onDelete: fn(async () => ({ success: true as const })),
      onEnd: fn(async () => ({ success: true as const })),
      onPause: fn(async () => ({ success: true as const })),
      onCleanup: fn(async () => ({ success: true as const })),
      onDeleteAssessment: fn(async () => ({ success: true as const, draftId: null })),
    },
  },
} satisfies Meta<typeof PlansScreen>
export default meta
type Story = StoryObj<typeof meta>
export const SavedPlans: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.queryByRole('button', { name: /Complete plan/i })).not.toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: 'Sync workouts' })).toBeVisible()
    await expect(
      canvas.getByRole('button', { name: 'Plan actions for First comfortable 10 km' }),
    ).toBeVisible()
    await expect(canvas.getByRole('region', { name: 'Next workout' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Publish workouts' })).toBeVisible()
  },
}
export const FitnessPlan: Story = {
  args: {
    data: {
      ...data,
      plans: [
        {
          ...data.plans[0],
          goalId: null,
          goalName: 'Running fitness',
          nextSession: nextWorkout('Easy run walk — conversational effort', '2026-12-22'),
          progress: { completed: 0, total: 12 },
          detailWindow: { startDate: '2026-12-22', endDate: '2027-01-18' },
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      canvas.getByRole('progressbar', { name: 'Workouts completed in this schedule' }),
    ).toHaveAttribute('value', '0')
    await expect(canvas.getByRole('button', { name: 'Publish workouts' })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Running fitness' })).toHaveAttribute(
      'href',
      '/training/plan/plan',
    )
    await expect(canvas.getByRole('status').closest('footer')).toBeNull()
  },
}
export const FitnessWorkoutDetails: Story = {
  args: FitnessPlan.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(
      canvas.getByRole('button', { name: 'View Easy run walk — conversational effort details' }),
    )
    const dialog = canvas.getByRole('dialog', { name: 'Easy run walk — conversational effort' })
    await expect(within(dialog).getByText('Workout steps')).toBeVisible()
    await expect(within(dialog).getByText('Warm up')).toBeVisible()
  },
}
export const FitnessPlanNarrow: Story = {
  args: FitnessPlan.args,
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const card = within(canvasElement).getByRole('article')
    await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth)
    await expect(within(card).getByRole('button', { name: 'Publish workouts' })).toBeVisible()
  },
}
export const NoUpcomingWorkout: Story = {
  args: {
    data: {
      ...data,
      plans: [{ ...data.plans[0], nextSession: null, progress: null }],
    },
  },
}
export const Empty: Story = { args: { data: { assessments: [], plans: [], drafts: [] } } }
export const Loading: Story = { args: { loading: true } }
export const Unavailable: Story = { args: { data: undefined } }
export const SingleAssessment: Story = {
  args: {
    data: {
      plans: [],
      drafts: [],
      assessments: [
        {
          assessmentId: 'assessment-one',
          goalId: 'one',
          goalName: 'Complete a 10 km run',
          goalType: 'COMPLETION',
          scheduledDate: '2026-12-16',
          datePassed: false,
          durationSeconds: 1200,
          publication: 'not_published',
          stage: 'scheduled',
          draftId: null,
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement).getByRole('article')
    const grid = card.closest('ul')!
    if (grid.clientWidth >= 700)
      await expect(card.getBoundingClientRect().width).toBeGreaterThan(grid.clientWidth * 0.95)
    await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth)
  },
}
export const SingleAssessmentNarrow: Story = {
  args: SingleAssessment.args,
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
  play: SingleAssessment.play,
}
export const AssessmentDeletionRetry: Story = {
  args: {
    data: {
      plans: [],
      drafts: [],
      assessments: [
        {
          assessmentId: 'assessment-one',
          goalId: 'one',
          goalName: 'Complete a 10 km run',
          goalType: 'COMPLETION',
          scheduledDate: '2026-12-16',
          datePassed: true,
          durationSeconds: 1200,
          publication: 'published',
          stage: 'deleting',
          draftId: null,
        },
      ],
    },
  },
}
export const AssessmentJourney: Story = {
  args: {
    data: {
      plans: [],
      drafts: [],
      assessments: [
        {
          assessmentId: 'assessment-one',
          goalId: 'one',
          goalName: 'Run my first 10 km',
          goalType: 'COMPLETION',
          scheduledDate: '2026-12-16',
          datePassed: false,
          durationSeconds: 1200,
          publication: 'not_published',
          stage: 'scheduled',
          draftId: null,
        },
        {
          assessmentId: 'assessment-two',
          goalId: 'two',
          goalName: 'Build a consistent running habit',
          goalType: 'CONSISTENCY',
          scheduledDate: '2026-12-15',
          datePassed: true,
          durationSeconds: 1200,
          publication: 'published',
          stage: 'record',
          draftId: null,
        },
        {
          assessmentId: 'assessment-three',
          goalId: 'three',
          goalName: 'Improve my 5 km',
          goalType: 'PERFORMANCE',
          scheduledDate: '2026-12-15',
          datePassed: true,
          durationSeconds: 1200,
          publication: 'published',
          stage: 'needs_attention',
          draftId: null,
        },
        {
          assessmentId: 'assessment-four',
          goalId: 'four',
          goalName: 'Run comfortably again',
          goalType: 'COMPLETION',
          scheduledDate: '2026-12-14',
          datePassed: true,
          durationSeconds: 1200,
          publication: 'published',
          stage: 'ready',
          draftId: null,
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('Assessment scheduled')).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Create training plan' })).toBeVisible()
  },
}
export const AssessmentJourneyNarrow: Story = {
  args: AssessmentJourney.args,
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
    for (const card of main.querySelectorAll('article'))
      await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth)
  },
}
export const AssessmentJourneyZoomed: Story = {
  args: AssessmentJourney.args,
  decorators: [
    (Story) => (
      <div style={{ width: 375, maxWidth: '100%', fontSize: '200%' }}>
        <Story />
      </div>
    ),
  ],
  play: AssessmentJourneyNarrow.play,
}
export const Recovery: Story = {
  args: { data: { assessments: [], plans: [], drafts: [{ ...data.drafts[0], resumable: false }] } },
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
      assessments: [],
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
export const PausedPlan: Story = {
  args: {
    data: {
      ...data,
      plans: [{ ...data.plans[0], status: 'PAUSED', cleanup: 'finished', nextSession: null }],
    },
  },
}

export const FinishConfirmation: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /^Plan actions for/ }))
    await userEvent.click(canvas.getByRole('button', { name: 'Finish plan' }))
    const dialog = within(canvas.getByRole('dialog'))
    await expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument()
    await expect(dialog.getByRole('button', { name: 'Keep plan' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Finish plan' })).toBeVisible()
  },
}

export const ThreeActivePlans: Story = {
  args: {
    data: {
      assessments: [],
      plans: [
        {
          ...data.plans[0],
          id: 'consistency',
          goalName: 'Run 3 times per week',
          goalType: 'CONSISTENCY',
          nextSession: nextWorkout('Easy run-walk assessment', '2026-12-07'),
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
      assessments: [],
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
