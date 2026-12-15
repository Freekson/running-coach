'use client'

import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import { RevisionPublication } from '../../../training/plan/revision-publication'
import {
  previewAssessmentPublicationAction,
  sendAssessmentPublicationAction,
} from '../../../training/plan/new/actions'

export function AssessmentPublication({
  assessmentId,
  initialPreview,
  disconnected,
}: {
  assessmentId: string
  initialPreview?: RevisionPublicationPreview
  disconnected?: boolean
}) {
  return (
    <RevisionPublication
      planId={assessmentId}
      revisionId={assessmentId}
      initialPreview={initialPreview}
      disconnected={disconnected}
      workoutDetailHref="/calendar"
      onPreview={previewAssessmentPublicationAction}
      onSend={sendAssessmentPublicationAction}
    />
  )
}
