import 'server-only'
import { cookies } from 'next/headers'
import { activityTimezoneCookie } from '@/lib/activity-history'
import { browserTimezoneFromCookie } from '@/lib/plan-constraints'

/** Untrusted browser hint; services still give the owner's saved preference priority. */
export async function getBrowserTimezone() {
  return browserTimezoneFromCookie((await cookies()).get(activityTimezoneCookie)?.value)
}
