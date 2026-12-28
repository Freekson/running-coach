'use client'

import type { ReactNode } from 'react'
import { PlanHistoryScreen, type PlanHistoryData } from './plan-history-screen'

export function PlanHistoryRoute({
  data,
  publication,
  assessment,
  publicationHistory,
  lifecycle,
}: {
  data: PlanHistoryData
  publication?: ReactNode
  assessment?: ReactNode
  publicationHistory?: ReactNode
  lifecycle?: ReactNode
}) {
  return (
    <PlanHistoryScreen
      data={data}
      publication={publication}
      assessment={assessment}
      publicationHistory={publicationHistory}
      lifecycle={lifecycle}
    />
  )
}
