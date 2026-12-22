'use client'

import type { ReactNode } from 'react'
import { PlanHistoryScreen, type PlanHistoryData } from './plan-history-screen'

export function PlanHistoryRoute({
  data,
  publication,
  assessment,
  publicationHistory,
  rename,
}: {
  data: PlanHistoryData
  publication?: ReactNode
  assessment?: ReactNode
  publicationHistory?: ReactNode
  rename?: ReactNode
}) {
  return (
    <PlanHistoryScreen
      data={data}
      publication={publication}
      assessment={assessment}
      publicationHistory={publicationHistory}
      rename={rename}
    />
  )
}
