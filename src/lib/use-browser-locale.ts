'use client'

import { useSyncExternalStore } from 'react'

const subscribe = () => () => {}
const browserLocale = () => navigator.language || 'en-US'
const serverLocale = () => 'en-US'

export function useBrowserLocale() {
  return useSyncExternalStore(subscribe, browserLocale, serverLocale)
}
