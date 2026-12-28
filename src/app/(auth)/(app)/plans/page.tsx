import { getOwnerContext } from '@/server/authorization/ownership'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getPlansOverview } from '@/server/plans/overview'
import { previewRevisionPublication } from '@/server/plans/publication'
import { getProviderConnectionStatus } from '@/server/provider/vault'
import { getTrainingSyncState } from '@/server/garmin/training-sync'
import { unavailableGarminSyncState } from '@/lib/garmin-sync-state'
import { planPublicationStatus } from '@/lib/plan-publication'
import { AccountUnavailable } from '../account-unavailable'
import { getAppUser } from '../access'
import { AppShell } from '../app-shell'
import { PlansRoute } from './plans-route'

export default async function PlansPage() {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const [data, measurement, intervals, trainingSync] = await Promise.allSettled([
    getPlansOverview(owner),
    getMeasurementSystem(owner),
    getProviderConnectionStatus(owner, 'INTERVALS'),
    getTrainingSyncState(owner),
  ])
  const overview = data.status === 'fulfilled' ? data.value : undefined
  const plans = await Promise.all(
    (overview?.plans ?? []).map(async (plan) => {
      if (plan.status !== 'ACTIVE' || plan.archived || !plan.revisionId) return plan
      try {
        const preview = await previewRevisionPublication(owner, {
          planId: plan.id,
          expectedRevisionId: plan.revisionId,
        })
        return {
          ...plan,
          hasPublicationChanges: preview.changes.length > 0,
          publicationStatus: planPublicationStatus(preview),
        }
      } catch {
        return plan
      }
    }),
  )
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      <PlansRoute
        ownerId={user.id}
        data={overview && { ...overview, plans }}
        trainingSync={
          trainingSync.status === 'fulfilled' ? trainingSync.value : unavailableGarminSyncState
        }
        publicationDisconnected={
          intervals.status === 'fulfilled' && intervals.value.status === 'DISCONNECTED'
        }
      />
    </AppShell>
  )
}
