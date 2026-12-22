'use client'
import { useRouter } from 'next/navigation'
import type { PlansOverview } from '@/lib/plans-overview'
import { PlansScreen } from './plans-screen'
import {
  previewRevisionPublicationAction,
  sendRevisionPublicationAction,
} from '../training/plan/new/actions'
import {
  endPlanAction,
  deleteDraftAction,
  deleteAssessmentAction,
  retryPlanCleanupAction,
  renamePlanAction,
} from './actions'
export function PlansRoute({
  data,
  ownerId,
  publicationDisconnected,
}: {
  data?: PlansOverview
  ownerId: string
  publicationDisconnected?: boolean
}) {
  const router = useRouter()
  return (
    <PlansScreen
      data={data}
      ownerId={ownerId}
      publicationActions={{
        onPreview: previewRevisionPublicationAction,
        onSend: sendRevisionPublicationAction,
      }}
      publicationDisconnected={publicationDisconnected}
      actions={{
        onRename: renamePlanAction,
        onEnd: endPlanAction,
        onDelete: deleteDraftAction,
        onCleanup: retryPlanCleanupAction,
        onDeleteAssessment: deleteAssessmentAction,
      }}
      onChanged={() => router.refresh()}
    />
  )
}
