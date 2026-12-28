import { AppShell } from '../app-shell'
import { AccountUnavailable } from '../account-unavailable'
import { getAppUser } from '../access'
import { getOwnerContext } from '@/server/authorization/ownership'
import { getTrainingSyncState } from '@/server/garmin/training-sync'
import { getGarminHealthSyncState } from '@/server/garmin/health-sync'
import { healthInitialImportReady } from '@/server/garmin/data-import'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { cookies } from 'next/headers'
import { getHealthPreferredTimezone, getHealthSnapshot } from '@/server/health/history'
import {
  getDashboardActivityOverview,
  getDashboardRecentActivities,
} from '@/server/activity/history'
import { activityTimezoneCookie } from '@/lib/activity-history'
import { browserTimezoneFromCookie, resolveAthleteTimezone } from '@/lib/plan-constraints'
import { getDashboardSchedule } from '@/server/plans/dashboard'
import { DashboardContent } from './dashboard-content'
import { Suspense } from 'react'
import { AssessmentRefinementRegion } from '../training/plan/assessment/assessment-region'
import { AssessmentSkeleton } from '../training/plan/assessment/assessment-skeleton'

export default async function DashboardPage() {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const now = new Date()
  const preferredTimezone = await getHealthPreferredTimezone(owner).catch(() => null)
  const browserTimezone = (await cookies()).get(activityTimezoneCookie)?.value
  const timezone = resolveAthleteTimezone(
    preferredTimezone,
    browserTimezoneFromCookie(browserTimezone),
  )
  const [measurement, trainingSync, healthSync, healthImport, overview, recent, health, schedule] =
    await Promise.allSettled([
      getMeasurementSystem(owner),
      getTrainingSyncState(owner),
      getGarminHealthSyncState(owner),
      healthInitialImportReady(owner),
      getDashboardActivityOverview(owner, timezone, now),
      getDashboardRecentActivities(owner, now),
      getHealthSnapshot(owner),
      getDashboardSchedule(owner, timezone, now),
    ])
  const measurementSystem = measurement.status === 'fulfilled' ? measurement.value : 'METRIC'
  return (
    <AppShell user={user} measurementSystem={measurementSystem}>
      <DashboardContent
        assessmentRefinements={
          <Suspense fallback={<AssessmentSkeleton />}>
            <AssessmentRefinementRegion owner={owner} />
          </Suspense>
        }
        asOfInstant={now.toISOString()}
        timezone={timezone}
        name={user.displayName ?? user.name}
        system={measurementSystem}
        overview={overview.status === 'fulfilled' ? overview.value : null}
        recent={recent.status === 'fulfilled' ? recent.value : null}
        health={health.status === 'fulfilled' ? health.value : null}
        trainingSync={trainingSync.status === 'fulfilled' ? trainingSync.value : null}
        healthSync={healthSync.status === 'fulfilled' ? healthSync.value : null}
        healthInitialImportReady={healthImport.status === 'fulfilled' ? healthImport.value : true}
        nextWorkout={schedule.status === 'fulfilled' ? schedule.value.nextWorkout : null}
        pausedPlanId={schedule.status === 'fulfilled' ? schedule.value.pausedPlanId : null}
      />
    </AppShell>
  )
}
