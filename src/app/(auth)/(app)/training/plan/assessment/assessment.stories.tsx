import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { PlanAssessmentCard } from './assessment-card'
import { assessmentFixture } from './assessment.fixtures'
import { ToastProvider } from '@/components/ui/Toast'

const meta = {
  title: 'Training/Initial assessment',
  component: PlanAssessmentCard,
  decorators: [
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
  args: {
    data: assessmentFixture,
    actions: {
      onSave: async () => ({ success: true }),
      onKeep: async () => ({ success: true }),
    },
  },
} satisfies Meta<typeof PlanAssessmentCard>
export default meta
type Story = StoryObj<typeof meta>
export const CompletedWithoutHeartRate: Story = {}
export const Planned: Story = {
  args: {
    data: {
      ...assessmentFixture,
      status: 'planned',
      result: null,
      refinement: { ...assessmentFixture.refinement, available: false },
    },
  },
}
export const AwaitingMatch: Story = {
  args: {
    data: {
      ...assessmentFixture,
      status: 'awaiting_match',
      result: null,
      refinement: { ...assessmentFixture.refinement, available: false },
    },
  },
}
export const Incomplete: Story = {
  args: {
    data: {
      ...assessmentFixture,
      status: 'incomplete',
      feedback: { effort: 'hard', discomfort: true, stoppedEarly: true },
      refinement: { ...assessmentFixture.refinement, available: false, caution: true },
    },
  },
}
export const Skipped: Story = {
  args: {
    data: {
      ...assessmentFixture,
      status: 'skipped',
      selection: 'skipped',
      result: null,
      refinement: { ...assessmentFixture.refinement, available: false },
    },
  },
}
export const FollowUp: Story = {
  args: {
    data: {
      ...assessmentFixture,
      refinement: {
        ...assessmentFixture.refinement,
        stage: 'follow_up',
        confidence: 'moderate',
        newRuns: 2,
      },
    },
  },
}
export const ReadOnly: Story = {
  args: {
    data: {
      ...assessmentFixture,
      active: false,
      refinement: { ...assessmentFixture.refinement, available: false },
    },
  },
}
export const SaveError: Story = {
  args: {
    actions: {
      onSave: async () => ({
        success: false,
        error: 'The matched result changed. Reload before retrying.',
      }),
      onKeep: async () => ({
        success: false,
        error: 'The plan changed. Reload before retrying.',
      }),
    },
  },
}
export const Pending: Story = {
  args: { actions: { onSave: () => new Promise(() => {}), onKeep: () => new Promise(() => {}) } },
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
export const Enlarged: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 375, maxWidth: '100%', fontSize: '200%' }}>
        <Story />
      </div>
    ),
  ],
}
