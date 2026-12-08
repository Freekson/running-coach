'use client'

import { useEffect, useSyncExternalStore, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { activityTimezoneCookie } from '@/lib/activity-history'
import { resolveAthleteTimezone } from '@/lib/plan-constraints'
import { useAthleteTimezone } from '@/lib/use-athlete-timezone'

const subscribe = () => () => {}
const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const serverTimezone = () => null

export function useActivityTimezone(serverZone: string, preferredTimezone?: string | null) {
  const timezone = useSyncExternalStore(subscribe, browserTimezone, serverTimezone)
  const athleteTimezone = useAthleteTimezone()
  const resolved = resolveAthleteTimezone(preferredTimezone, athleteTimezone ?? timezone)
  const { refresh } = useRouter()
  const [, startTransition] = useTransition()
  useEffect(() => {
    if (!timezone) return
    const encoded = encodeURIComponent(timezone)
    const cookie = `${activityTimezoneCookie}=${encoded}`
    if (!document.cookie.split('; ').includes(cookie)) {
      document.cookie = `${cookie}; Path=/; SameSite=Lax; Max-Age=31536000`
    }
    if (resolved !== serverZone) startTransition(() => refresh())
  }, [timezone, resolved, serverZone, refresh])
  return {
    timezone: timezone === null ? null : resolved,
    ready: timezone !== null && resolved === serverZone,
  }
}
