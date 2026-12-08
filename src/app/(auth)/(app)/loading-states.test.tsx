// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AdminSkeleton } from './admin/admin-skeleton'
import { SettingsSkeleton } from './settings/settings-skeleton'
import { ActivityDetailSkeleton } from './training/[id]/activity-detail-skeleton'
import { MatchingSkeleton } from './training/[id]/match/matching-skeleton'
import { PlanHistorySkeleton } from './training/plan/[id]/plan-history-skeleton'
import { PlanReviewSkeleton, PlanSetupSkeleton } from './training/plan/new/plan-wizard-skeleton'
import { AuthSkeleton } from '../auth-skeleton'
import { DashboardSkeleton } from './dashboard/dashboard-skeleton'
import { GoalsSkeleton } from './goals/goals-skeleton'
import { HealthSkeleton } from './health/health-skeleton'
import { PlanWizardSkeleton } from './training/plan/new/plan-wizard-skeleton'
import styles from '@/components/ui/Skeleton/Skeleton.module.scss'
import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { ActivityHistorySkeleton } from './training/activity-history-skeleton'

it.each([
  { name: 'dashboard', Component: DashboardSkeleton },
  { name: 'goals', Component: GoalsSkeleton },
  { name: 'health', Component: HealthSkeleton },
  { name: 'wizard', Component: PlanWizardSkeleton },
  { name: 'calendar', Component: CalendarSkeleton },
  { name: 'activity history', Component: ActivityHistorySkeleton },
])('keeps the $name loading announcement outside busy content', ({ Component }) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<Component />)
  const status = host.querySelector('[role="status"]')!
  expect(status).not.toBeNull()
  expect(status.closest('[aria-busy="true"], [aria-hidden="true"]')).toBeNull()
  expect(host.querySelector('[role="region"][aria-busy="true"]')).not.toBeNull()
})

it('server-renders distinct noninteractive page, table, form and chart layouts before hydration', () => {
  const inventory = Object.fromEntries(
    Object.entries({
      admin: <AdminSkeleton />,
      settings: <SettingsSkeleton />,
      activity: <ActivityDetailSkeleton />,
      matching: <MatchingSkeleton />,
      history: <PlanHistorySkeleton />,
      setup: <PlanSetupSkeleton />,
      review: <PlanReviewSkeleton />,
      invitation: <AuthSkeleton signup />,
    }).map(([name, component]) => {
      const host = document.createElement('div')
      host.innerHTML = renderToStaticMarkup(component)
      expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
      expect(host.querySelector('button, input, a[href], [tabindex]')).toBeNull()
      return [
        name,
        {
          cards: host.querySelectorAll('.card').length,
          rows: host.querySelectorAll('tr').length,
          fields: host.querySelectorAll(`.${styles.control}`).length,
          charts: host.querySelectorAll(`.${styles.chart}`).length,
          calendar: host.querySelectorAll('[data-skeleton-day]').length,
        },
      ]
    }),
  )
  expect(inventory).toMatchInlineSnapshot(`
    {
      "activity": {
        "calendar": 0,
        "cards": 3,
        "charts": 2,
        "fields": 1,
        "rows": 0,
      },
      "admin": {
        "calendar": 0,
        "cards": 3,
        "charts": 0,
        "fields": 2,
        "rows": 12,
      },
      "history": {
        "calendar": 7,
        "cards": 4,
        "charts": 0,
        "fields": 8,
        "rows": 0,
      },
      "invitation": {
        "calendar": 0,
        "cards": 0,
        "charts": 0,
        "fields": 4,
        "rows": 0,
      },
      "matching": {
        "calendar": 0,
        "cards": 2,
        "charts": 0,
        "fields": 4,
        "rows": 0,
      },
      "review": {
        "calendar": 7,
        "cards": 3,
        "charts": 0,
        "fields": 6,
        "rows": 0,
      },
      "settings": {
        "calendar": 0,
        "cards": 5,
        "charts": 0,
        "fields": 13,
        "rows": 0,
      },
      "setup": {
        "calendar": 0,
        "cards": 1,
        "charts": 0,
        "fields": 5,
        "rows": 0,
      },
    }
  `)
})
