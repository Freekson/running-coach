'use client'
import { useRouter } from 'next/navigation'
import type { PlansOverview } from '@/lib/plans-overview'
import { PlansScreen } from './plans-screen'
import { endPlanAction, deleteDraftAction, retryPlanCleanupAction } from './actions'
export function PlansRoute({ data, ownerId }: { data?: PlansOverview; ownerId: string }) {
  const router = useRouter()
  return (
    <PlansScreen
      data={data}
      ownerId={ownerId}
      actions={{
        onEnd: endPlanAction,
        onDelete: deleteDraftAction,
        onCleanup: retryPlanCleanupAction,
      }}
      onChanged={() => router.refresh()}
    />
  )
}
