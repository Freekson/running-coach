'use client'

import type { ReactNode } from 'react'
import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { PlanHistoryScreen, type PlanHistoryData } from './plan-history-screen'

export function PlanHistoryRoute({
  data,
  publication,
  assessment,
}: {
  data: PlanHistoryData
  publication?: ReactNode
  assessment?: ReactNode
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  return (
    <PlanHistoryScreen
      data={data}
      publication={publication}
      assessment={assessment}
      pending={pending}
      onSelectVersion={(id) => {
        if (id !== data.revision.id)
          startTransition(() => router.push(`/training/plan/${data.planId}?revisionId=${id}`))
      }}
    />
  )
}
