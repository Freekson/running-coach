'use client'

import { RevisionPublication } from './revision-publication'
import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import { previewRevisionPublicationAction, sendRevisionPublicationAction } from './new/actions'

export function RevisionPublicationRoute(props: {
  planId: string
  revisionId: string
  initialPreview?: RevisionPublicationPreview
  disconnected?: boolean
}) {
  return (
    <RevisionPublication
      {...props}
      primaryAction
      onPreview={previewRevisionPublicationAction}
      onSend={sendRevisionPublicationAction}
    />
  )
}
