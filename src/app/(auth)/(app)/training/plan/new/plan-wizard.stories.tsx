import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { ToastProvider } from '@/components/ui/Toast'
import { PlanWizard, type PlanWizardProps } from './plan-wizard'
import { PlanReview } from './plan-review'
import { PlanWizardSkeleton } from './plan-wizard-skeleton'
import { refreshChoice, refreshPreview, refreshSaved } from '../refresh/plan-refresh.fixtures'
import {
  wizardArtifact,
  wizardGoal,
  wizardOwner,
  wizardPreview,
  wizardSaved,
  wizardSetup,
} from './plan-wizard.fixtures'
import { wizardGoalStorageKey, wizardStorageKey } from './wizard-state'

const args: PlanWizardProps = {
  ownerId: `storybook-${wizardOwner}`,
  goals: [wizardGoal],
  onStartAssessment: async () => ({ success: true, value: null }),
  onOpen: async () => ({ success: true, value: wizardSetup }),
  onExport: async () => ({ success: true, value: wizardArtifact }),
  onValidateExport: async ({ requestId }) => ({
    success: true,
    value:
      requestId === wizardArtifact.requestId
        ? wizardArtifact
        : requestId === refreshSaved.exportState.result.requestId
          ? refreshSaved.exportState.result
          : null,
  }),
  onSchedule: async (input) => ({
    success: true,
    value: { version: input.expectedVersion + 1, constraints: input.constraints },
  }),
  onCreateGoal: async () => wizardGoal,
  onPreview: async () => ({ success: true, value: wizardPreview }),
  onRecover: async () => ({ success: true, value: null }),
  onApprove: async () => ({
    success: true,
    value: { approved: true, planId: 'story', revisionId: 'story', revisionNumber: 1 },
  }),
}
const meta = {
  decorators: [
    (Story) => (
      <AppRouterContext.Provider
        value={{
          back: fn(),
          forward: fn(),
          refresh: fn(),
          push: fn(),
          replace: fn(),
          prefetch: fn(),
          bfcacheId: 'plan-wizard-story',
        }}
      >
        <ToastProvider>
          <Story />
        </ToastProvider>
      </AppRouterContext.Provider>
    ),
  ],
  title: 'Training/Plan creation',
  component: PlanWizard,
  args,
} satisfies Meta<typeof PlanWizard>
export default meta
type Story = StoryObj<typeof meta>
export const GuidedFlow: Story = {}
export const ResumeSelectedServerDraft: Story = {
  args: {
    ownerId: 'storybook-resume-selected-server-draft',
    initialGoalId: wizardGoal.id,
    resume: {
      goalId: wizardGoal.id,
      setup: { ...wizardSetup, draftId: '00000000-0000-4000-8000-000000000556', version: 9 },
    },
  },
  beforeEach: ({ args }) => {
    localStorage.setItem(wizardStorageKey(args.ownerId), JSON.stringify(wizardSaved))
  },
}
export const ChatGPTExchange: Story = {
  args: { ownerId: 'storybook-run88-exchange' },
  beforeEach: ({ args }) => {
    localStorage.setItem(
      wizardStorageKey(args.ownerId),
      JSON.stringify({
        ...wizardSaved,
        step: 2,
        text: '',
        exportState: { ...wizardSaved.exportState, result: undefined },
      }),
    )
  },
}
export const MobileChatGPTExchange: Story = {
  ...ChatGPTExchange,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
}
export const ResponseFileImport: Story = {
  args: { ownerId: 'storybook-response-file-import' },
  beforeEach: ({ args }) => {
    localStorage.setItem(
      wizardStorageKey(args.ownerId),
      JSON.stringify({ ...wizardSaved, step: 2, text: '' }),
    )
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const input = canvas.getByLabelText<HTMLInputElement>('Response JSON file')
    const button = canvas.getByRole('button', { name: 'Continue' })
    const footer = canvasElement.querySelector('footer')!
    const file = new File([wizardSaved.text], 'training-plan.json', { type: 'application/json' })
    let finish!: (text: string) => void
    Object.defineProperty(file, 'text', {
      value: () =>
        new Promise<string>((resolve) => {
          finish = resolve
        }),
    })
    await document.fonts.ready
    await waitFor(() => expect(canvas.getByText('Draft saved locally')).toBeVisible())
    const before = footer.getBoundingClientRect()
    const buttonWidth = button.getBoundingClientRect().width
    await userEvent.upload(input, file)
    await expect(button).toHaveAttribute('aria-busy', 'true')
    await expect(canvas.queryByText('Paste JSON instead')).not.toBeInTheDocument()
    await expect(canvas.queryByText('Reading response file…')).not.toBeInTheDocument()
    await expect(
      Math.abs(footer.getBoundingClientRect().top - before.top),
      'Footer position while reading',
    ).toBeLessThan(1)
    await expect(
      Math.abs(button.getBoundingClientRect().width - buttonWidth),
      'Continue width while reading',
    ).toBeLessThan(1)
    finish(wizardSaved.text)
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
    await expect(input.files?.[0]?.name).toBe('training-plan.json')
    await expect(canvas.getByText('Selected file: training-plan.json')).toBeVisible()
    await expect(canvas.queryByText('Paste JSON instead')).not.toBeInTheDocument()
    await waitFor(() => expect(canvas.getByText('Draft saved locally')).toBeVisible())
    await expect(
      Math.abs(footer.getBoundingClientRect().top - before.top),
      'Footer position after reading',
    ).toBeLessThan(1)
  },
}
export const RestoredCoreDefaults: Story = {
  ...ChatGPTExchange,
  args: { ownerId: 'storybook-run88-saved-exclusions' },
  beforeEach: ({ args }) => {
    localStorage.setItem(
      wizardStorageKey(args.ownerId),
      JSON.stringify({
        ...wizardSaved,
        step: 2,
        text: '',
        exportState: {
          ...wizardSaved.exportState,
          result: undefined,
          consent: {
            ...wizardSaved.exportState!.consent,
            recordedActivityMetrics: false,
            activityHeartRate: false,
            recordedLaps: false,
            athleteReport: false,
          },
          background: { experience: 'unknown', firstWorkoutEver: null },
        },
      }),
    )
  },
}
export const ExportFailure: Story = {
  ...ChatGPTExchange,
  args: {
    ownerId: 'storybook-run88-export-failure',
    onExport: async () => ({
      success: false,
      error: 'Your request could not be prepared. Please try again.',
    }),
  },
}
export const PastStartDate: Story = {
  ...ChatGPTExchange,
  args: {
    ownerId: 'storybook-past-start-date',
    onExport: async () => ({
      success: false,
      error:
        'The workout start date is in the past in your plan timezone. Return to Goal & Schedule and choose today or a later date.',
    }),
  },
}
export const StaleSchedule: Story = {
  ...ChatGPTExchange,
  args: {
    ownerId: 'storybook-stale-schedule',
    onExport: async () => ({
      success: false,
      error: 'The draft or plan changed. Reopen the request and try again.',
      recovery: 'schedule',
    }),
  },
}
export const GoalAndSchedule: Story = {
  args: { ownerId: 'storybook-run86-step-one' },
  beforeEach: ({ args }) => {
    localStorage.setItem(
      wizardStorageKey(args.ownerId),
      JSON.stringify({ ...wizardSaved, step: 1 }),
    )
  },
}
export const ReturningRunner: Story = {
  args: { ownerId: 'storybook-run86-returning' },
  beforeEach: ({ args }) => {
    localStorage.setItem(
      wizardStorageKey(args.ownerId),
      JSON.stringify({
        ...wizardSaved,
        step: 1,
        exportState: {
          ...wizardSaved.exportState,
          background: { experience: 'returning_runner', firstWorkoutEver: null },
        },
      }),
    )
  },
}
export const RestoredGoalDate: Story = {
  args: { ownerId: 'storybook-restored-goal-date' },
  beforeEach: ({ args }) => {
    localStorage.setItem(
      wizardStorageKey(args.ownerId),
      JSON.stringify({
        ...wizardSaved,
        setup: { ...wizardSetup, goalDate: '2026-11-20' },
      }),
    )
  },
}
export const SavedDraftUnavailable: Story = {
  args: { ownerId: 'storybook-draft-read-unavailable' },
  beforeEach: ({ args }) => {
    const key = wizardStorageKey(args.ownerId)
    const getItem = Storage.prototype.getItem
    Storage.prototype.getItem = function (this: Storage, name) {
      if (name === key) throw new DOMException('Storage unavailable', 'SecurityError')
      return getItem.call(this, name)
    }
    return () => {
      Storage.prototype.getItem = getItem
    }
  },
}
export const AutoRestoreSavedGoal: Story = {
  args: {
    ownerId: 'storybook-run86-recovery',
    goals: [
      wizardGoal,
      { ...wizardGoal, id: '00000000-0000-4000-8000-000000000103', name: 'Second saved goal' },
    ],
  },
  beforeEach: ({ args }) => {
    localStorage.removeItem(wizardStorageKey(args.ownerId))
    localStorage.setItem(
      wizardGoalStorageKey(args.ownerId, wizardGoal.id),
      JSON.stringify(wizardSaved),
    )
    localStorage.setItem(
      wizardGoalStorageKey(args.ownerId, '00000000-0000-4000-8000-000000000103'),
      JSON.stringify({
        ...wizardSaved,
        goalId: '00000000-0000-4000-8000-000000000103',
        setup: {
          ...wizardSetup,
          goalName: 'Second saved goal',
          draftId: '00000000-0000-4000-8000-000000000104',
        },
        exportState: { ...wizardSaved.exportState, result: undefined },
        text: 'Saved second-goal response',
      }),
    )
  },
}
export const NoGoals: Story = { args: { ownerId: 'storybook-no-goals', goals: [] } }
export const RefreshFlow: Story = {
  args: {
    ownerId: 'storybook-refresh',
    refresh: refreshChoice,
    onOpen: async () => ({ success: true, value: { ...wizardSetup, mode: 'refresh' } }),
    onExport: async () => ({ success: true, value: refreshSaved.exportState.result }),
    onPreview: async () => ({ success: true, value: refreshPreview }),
  },
}
export const ChangedGoalDate: Story = {
  args: {
    ownerId: 'storybook-changed-goal',
    refresh: refreshChoice,
    onOpen: async () => ({
      success: false,
      error:
        'The goal date changed since this plan was approved. Create a new training plan for the updated goal; your saved versions are preserved.',
    }),
  },
}
export const RefreshReview: Story = {
  render: () => (
    <PlanReview
      preview={refreshPreview.preview}
      timezone="Asia/Tokyo"
      goalName={wizardGoal.name}
      sessionsPerWeek={3}
    />
  ),
}
export const NarrowRefreshReview: Story = {
  ...RefreshReview,
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
export const ServiceFailure: Story = {
  args: {
    ownerId: 'storybook-unavailable',
    onOpen: async () => ({
      success: false,
      error: 'Your draft could not be opened. Please try again.',
    }),
  },
}
export const Review: Story = {
  render: () => (
    <PlanReview
      preview={wizardPreview.preview}
      timezone="Asia/Tokyo"
      goalName={wizardGoal.name}
      sessionsPerWeek={3}
    />
  ),
}
export const NarrowReview: Story = {
  ...Review,
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}

const demandingPreview = structuredClone(wizardPreview.preview)
demandingPreview.warnings.push({
  ...demandingPreview.warnings[0],
  id: 'fedcba987654fedcba987654',
  code: 'duration_unknown',
  evidence: {
    proposed: 0,
    observed: 3600,
    unit: 's',
    window: demandingPreview.response.detailWindow,
  },
})
export const SessionDurationConcern: Story = {
  render: () => (
    <PlanReview
      preview={demandingPreview}
      timezone="Asia/Tokyo"
      goalName={wizardGoal.name}
      sessionsPerWeek={3}
    />
  ),
}
export const InitialAssessmentRecommendation: Story = {
  render: () => (
    <PlanReview
      preview={wizardPreview.preview}
      timezone="Asia/Tokyo"
      goalName={wizardGoal.name}
      sessionsPerWeek={3}
    />
  ),
}
export const ReviewAndSave: Story = {
  args: { ownerId: 'storybook-run90-review' },
  beforeEach: ({ args }) =>
    localStorage.setItem(
      wizardStorageKey(args.ownerId),
      JSON.stringify({ ...wizardSaved, step: 2 }),
    ),
}

export const Loading: Story = { render: () => <PlanWizardSkeleton /> }

export const ExistingApprovedPlan: Story = {
  args: {
    ownerId: 'storybook-run96-existing',
    initialGoalId: wizardGoal.id,
    approvedPlans: [{ ...refreshChoice, goalId: wizardGoal.id }],
  },
}
export const GoalEntry: Story = {
  args: { ownerId: 'storybook-run96-goal', initialGoalId: wizardGoal.id },
}
