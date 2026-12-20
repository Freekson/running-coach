'use client'

import type { ReactNode } from 'react'
import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { PlanHistoryScreen, type PlanHistoryData } from './plan-history-screen'

export function PlanHistoryRoute({
  data,
  publication,
  assessment,
  publicationHistory,
}: {
  data: PlanHistoryData
  publication?: ReactNode
  assessment?: ReactNode
  publicationHistory?: ReactNode
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  return (
    <PlanHistoryScreen
      data={data}
      publication={publication}
      assessment={assessment}
      publicationHistory={publicationHistory}
      pending={pending}
      onSelectVersion={(id) => {
        if (id !== data.revision.id)
          startTransition(() => router.push(`/training/plan/${data.planId}?revisionId=${id}`))
      }}
    />
  )
}
