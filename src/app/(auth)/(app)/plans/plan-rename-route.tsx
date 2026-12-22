'use client'

import { useRouter } from 'next/navigation'
import { renamePlanAction } from './actions'
import { PlanRename } from './plan-rename'

export function PlanRenameRoute(props: {
  planId: string
  name: string | null
  fallbackName: string
}) {
  const router = useRouter()
  return <PlanRename {...props} onRename={renamePlanAction} onChanged={() => router.refresh()} />
}
