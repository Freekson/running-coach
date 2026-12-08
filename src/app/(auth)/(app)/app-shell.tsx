import { Suspense, type ComponentProps } from 'react'
import { AppShellView } from './app-shell-view'
import { PlanReminderRegion } from './plan-reminders/plan-reminder-region'
import { cookies } from 'next/headers'
import { getHealthPreferredTimezone } from '@/server/health/history'
import { getOwnerContext } from '@/server/authorization/ownership'
import { activityTimezoneCookie } from '@/lib/activity-history'
import { browserTimezoneFromCookie, resolveAthleteTimezone } from '@/lib/plan-constraints'
import { AthleteTimezoneProvider } from '@/lib/use-athlete-timezone'

export async function AppShell(props: Omit<ComponentProps<typeof AppShellView>, 'reminders'>) {
  const preferredTimezone = await getHealthPreferredTimezone(getOwnerContext(props.user))
  const browser = browserTimezoneFromCookie((await cookies()).get(activityTimezoneCookie)?.value)
  return (
    <AthleteTimezoneProvider
      preferredTimezone={preferredTimezone}
      serverZone={resolveAthleteTimezone(preferredTimezone, browser)}
    >
      <AppShellView
        {...props}
        reminders={
          <Suspense fallback={null}>
            <PlanReminderRegion user={props.user} />
          </Suspense>
        }
      />
    </AthleteTimezoneProvider>
  )
}
