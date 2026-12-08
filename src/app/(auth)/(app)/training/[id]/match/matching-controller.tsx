'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { ActivityMatchingData } from '@/lib/activity-matching'
import { linkActivityAction, unlinkActivityAction } from './actions'
import { ActivityMatching } from './activity-matching'
import { MatchingSkeleton } from './matching-skeleton'
import { useAthleteTimezoneReady } from '@/lib/use-athlete-timezone'

export function MatchingController({ data }: { data: ActivityMatchingData }) {
  const router = useRouter()
  const [refreshing, startTransition] = useTransition()
  const timezoneReady = useAthleteTimezoneReady(data.timezone)
  if (!timezoneReady) return <MatchingSkeleton />
  return (
    <ActivityMatching
      data={data}
      refreshing={refreshing}
      onLink={linkActivityAction}
      onUnlink={unlinkActivityAction}
      onReload={() => startTransition(() => router.refresh())}
      onSearch={(date) =>
        startTransition(() =>
          router.push(`/training/${data.activityId}/match?date=${encodeURIComponent(date)}`),
        )
      }
    />
  )
}
