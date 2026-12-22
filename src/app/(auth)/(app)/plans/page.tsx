import { getOwnerContext } from '@/server/authorization/ownership'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getPlansOverview } from '@/server/plans/overview'
import { getProviderConnectionStatus } from '@/server/provider/vault'
import { AccountUnavailable } from '../account-unavailable'
import { getAppUser } from '../access'
import { AppShell } from '../app-shell'
import { PlansRoute } from './plans-route'

export default async function PlansPage() {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const [data, measurement, intervals] = await Promise.allSettled([
    getPlansOverview(owner),
    getMeasurementSystem(owner),
    getProviderConnectionStatus(owner, 'INTERVALS'),
  ])
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      <PlansRoute
        ownerId={user.id}
        data={data.status === 'fulfilled' ? data.value : undefined}
        publicationDisconnected={
          intervals.status === 'fulfilled' && intervals.value.status === 'DISCONNECTED'
        }
      />
    </AppShell>
  )
}
