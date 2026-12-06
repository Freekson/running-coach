import { getOwnerContext } from '@/server/authorization/ownership'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getPlansOverview } from '@/server/plans/overview'
import { AccountUnavailable } from '../account-unavailable'
import { getAppUser } from '../access'
import { AppShell } from '../app-shell'
import { PlansScreen } from './plans-screen'

export default async function PlansPage() {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const owner = getOwnerContext(user)
  const [data, measurement] = await Promise.allSettled([
    getPlansOverview(owner),
    getMeasurementSystem(owner),
  ])
  return (
    <AppShell
      user={user}
      measurementSystem={measurement.status === 'fulfilled' ? measurement.value : 'METRIC'}
    >
      <PlansScreen ownerId={user.id} data={data.status === 'fulfilled' ? data.value : undefined} />
    </AppShell>
  )
}
