import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { AdminSkeleton } from './admin/admin-skeleton'
import { DashboardSkeleton } from './dashboard/dashboard-skeleton'
import { GoalsSkeleton } from './goals/goals-skeleton'
import { HealthSkeleton } from './health/health-skeleton'
import { SettingsSkeleton } from './settings/settings-skeleton'
import { ActivityDetailSkeleton } from './training/[id]/activity-detail-skeleton'
import { MatchingSkeleton } from './training/[id]/match/matching-skeleton'
import { PlanHistorySkeleton } from './training/plan/[id]/plan-history-skeleton'
import {
  PlanWizardSkeleton,
  PlanReviewSkeleton,
  PlanSetupSkeleton,
} from './training/plan/new/plan-wizard-skeleton'
import { AssessmentSkeleton } from './training/plan/assessment/assessment-skeleton'
import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { AuthSkeleton } from '../auth-skeleton'

const meta = {
  title: 'App/Loading states',
  component: SettingsSkeleton,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof SettingsSkeleton>
export default meta
type Story = StoryObj<typeof meta>
export const Settings: Story = {}
export const Administration: Story = { render: () => <AdminSkeleton /> }
export const Dashboard: Story = { render: () => <DashboardSkeleton /> }
export const Goals: Story = { render: () => <GoalsSkeleton /> }
export const Health: Story = { render: () => <HealthSkeleton /> }
export const ActivityDetail: Story = { render: () => <ActivityDetailSkeleton /> }
export const Matching: Story = { render: () => <MatchingSkeleton /> }
export const PlanHistory: Story = { render: () => <PlanHistorySkeleton /> }
export const Wizard: Story = { render: () => <PlanWizardSkeleton /> }
export const PlanReview: Story = { render: () => <PlanReviewSkeleton /> }
export const PlanSetup: Story = { render: () => <PlanSetupSkeleton /> }
export const Assessment: Story = { render: () => <AssessmentSkeleton /> }
export const CalendarWeek: Story = { render: () => <CalendarSkeleton /> }
export const CalendarMonth: Story = { render: () => <CalendarSkeleton view="month" /> }
export const Invitation: Story = { render: () => <AuthSkeleton signup /> }
