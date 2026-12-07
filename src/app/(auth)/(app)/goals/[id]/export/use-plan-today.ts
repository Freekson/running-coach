'use client'

import { useSyncExternalStore } from 'react'
import { healthLocalDay } from '@/lib/health-history'

function subscribe(onChange: () => void) {
  const timer = window.setInterval(onChange, 60_000)
  window.addEventListener('focus', onChange)
  document.addEventListener('visibilitychange', onChange)
  return () => {
    window.clearInterval(timer)
    window.removeEventListener('focus', onChange)
    document.removeEventListener('visibilitychange', onChange)
  }
}

export function usePlanToday(timezone: string, serverToday: string) {
  return useSyncExternalStore(
    subscribe,
    () => healthLocalDay(new Date().toISOString(), timezone),
    () => serverToday,
  )
}
