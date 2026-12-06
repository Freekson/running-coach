import { redirect } from 'next/navigation'
import { getAppUser } from '../access'
import { AccountUnavailable } from '../account-unavailable'

/** Compatibility destination for bookmarks to the retired standalone editor. */
export default async function WorkoutsPage() {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  redirect('/app/plans')
}
