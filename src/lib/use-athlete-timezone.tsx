'use client'

import {
  createContext,
  useContext,
  useEffect,
  useSyncExternalStore,
  useTransition,
  type ReactNode,
} from 'react'
import { useRouter } from 'next/navigation'
import { activityTimezoneCookie } from './activity-history'
import { resolveAthleteTimezone, timezoneSchema } from './plan-constraints'
import { calendarToday } from './training-calendar'

const TimezoneContext = createContext<{
  preferredTimezone: string | null
  serverZone: string
} | null>(null)
const subscribe = (onChange: () => void) => {
  window.addEventListener('focus', onChange)
  return () => window.removeEventListener('focus', onChange)
}
const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const serverTimezone = () => null
const subscribeDay = (onChange: () => void) => {
  const timer = window.setInterval(onChange, 60_000)
  window.addEventListener('focus', onChange)
  document.addEventListener('visibilitychange', onChange)
  return () => {
    window.clearInterval(timer)
    window.removeEventListener('focus', onChange)
    document.removeEventListener('visibilitychange', onChange)
  }
}

/** Without a valid preference, wait for hydration before using the browser fallback. */
export function useAthleteTimezone() {
  const preferred = timezoneSchema.safeParse(useContext(TimezoneContext)?.preferredTimezone).data
  const browser = useSyncExternalStore(subscribe, browserTimezone, serverTimezone)
  return preferred
    ? resolveAthleteTimezone(preferred, browser)
    : browser === null
      ? null
      : resolveAthleteTimezone(null, browser)
}

/** A changing local-day key for client calculations that survive router refreshes. */
export function useAthleteToday() {
  const timezone = useAthleteTimezone()
  return useSyncExternalStore(
    subscribeDay,
    () => (timezone ? calendarToday(timezone) : ''),
    () => '',
  )
}

/** Server-filtered views wait until their data matches the resolved athlete zone. */
export function useAthleteTimezoneReady(dataZone?: string) {
  const context = useContext(TimezoneContext)
  const timezone = useAthleteTimezone()
  const serverZone = context?.serverZone
  const { refresh } = useRouter()
  const [, startTransition] = useTransition()
  useEffect(() => {
    // The shell may have read a newer preference than this view. Its provider
    // only reconciles its own serverZone, so the view must recover its stale data.
    if (timezone && serverZone === timezone && dataZone && dataZone !== timezone) {
      startTransition(() => refresh())
    }
  }, [timezone, serverZone, dataZone, refresh])
  return !context || (timezone !== null && timezone === (dataZone ?? context.serverZone))
}

export function AthleteTimezoneProvider({
  children,
  preferredTimezone,
  serverZone,
}: {
  children: ReactNode
  preferredTimezone: string | null
  serverZone: string
}) {
  const browser = useSyncExternalStore(subscribe, browserTimezone, serverTimezone)
  const { refresh } = useRouter()
  const [, startTransition] = useTransition()
  useEffect(() => {
    if (!browser) return
    const cookie = `${activityTimezoneCookie}=${encodeURIComponent(browser)}`
    if (!document.cookie.split('; ').includes(cookie)) {
      document.cookie = `${cookie}; Path=/; SameSite=Lax; Max-Age=31536000`
    }
    if (resolveAthleteTimezone(preferredTimezone, browser) !== serverZone) {
      startTransition(() => refresh())
    }
  }, [browser, preferredTimezone, serverZone, refresh])
  useEffect(() => {
    if (!browser) return
    const timezone = resolveAthleteTimezone(preferredTimezone, browser)
    let day = calendarToday(timezone)
    const checkDay = () => {
      const next = calendarToday(timezone)
      if (next !== day) {
        day = next
        startTransition(() => refresh())
      }
    }
    const timer = window.setInterval(checkDay, 60_000)
    window.addEventListener('focus', checkDay)
    document.addEventListener('visibilitychange', checkDay)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', checkDay)
      document.removeEventListener('visibilitychange', checkDay)
    }
  }, [browser, preferredTimezone, refresh])
  return (
    <TimezoneContext.Provider value={{ preferredTimezone, serverZone }}>
      {children}
    </TimezoneContext.Provider>
  )
}
