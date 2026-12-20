'use client'

import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import { RevisionPublication } from '../../../training/plan/revision-publication'
import { useAssessmentSchedule } from './assessment-schedule'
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
  const { preparePublication, savedDate } = useAssessmentSchedule()
  const previewDate = initialPreview?.workouts[0]?.scheduledDate
  return (
    <RevisionPublication
      key={`${assessmentId}:${savedDate}:${previewDate ?? ''}`}
      planId={assessmentId}
      revisionId={assessmentId}
      initialPreview={previewDate === savedDate ? initialPreview : undefined}
      disconnected={disconnected}
      primaryAction
      assessment
      beforeReview={preparePublication}
      onChooseDate={() => {
        requestAnimationFrame(() => document.getElementById('assessment-date')?.focus())
      }}
      workoutDetailHref="/calendar"
      onPreview={previewAssessmentPublicationAction}
      onSend={sendAssessmentPublicationAction}
    />
  )
}
