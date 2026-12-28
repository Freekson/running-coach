'use client'
import { useRouter } from 'next/navigation'
import type { PlansOverview } from '@/lib/plans-overview'
import type { GarminSyncState } from '@/lib/garmin-sync-state'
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
  pausePlanAction,
} from './actions'
export function PlansRoute({
  data,
  ownerId,
  trainingSync,
  publicationDisconnected,
}: {
  data?: PlansOverview
  ownerId: string
  trainingSync: GarminSyncState
  publicationDisconnected?: boolean
}) {
  const router = useRouter()
  return (
    <PlansScreen
      data={data}
      ownerId={ownerId}
      trainingSync={trainingSync}
      publicationActions={{
        onPreview: previewRevisionPublicationAction,
        onSend: sendRevisionPublicationAction,
      }}
      publicationDisconnected={publicationDisconnected}
      actions={{
        onRename: renamePlanAction,
        onEnd: endPlanAction,
        onPause: pausePlanAction,
        onDelete: deleteDraftAction,
        onCleanup: retryPlanCleanupAction,
        onDeleteAssessment: deleteAssessmentAction,
      }}
      onChanged={() => router.refresh()}
    />
  )
}
