import type { GoalInput } from './goals'
import type { PlanStatus } from './plan-lifecycle'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import type { PlanPublicationStatus } from './plan-publication'
export type PlansOverview = {
  assessments: {
    assessmentId: string
    goalId: string | null
    goalName: string
    goalType?: GoalInput['type']
    scheduledDate: string
    datePassed: boolean
    durationSeconds: number | null
    publication: 'not_published' | 'published' | 'pending' | 'attention'
    stage: 'scheduled' | 'record' | 'needs_attention' | 'ready' | 'deleting'
    draftId: string | null
  }[]
  plans: {
    id: string
    name?: string | null
    goalId: string | null
    goalName: string
    goalType?: GoalInput['type']
    archived: boolean
    status: PlanStatus
    endedAt: string | null
    revisionId: string | null
    cleanup: 'kept' | 'pending' | 'finished'
    publication: 'unsent' | 'sent' | 'partial' | 'attention'
    publicationStatus?: PlanPublicationStatus
    hasPublicationChanges?: boolean
    nextSession: {
      id: string
      name: string
      date: string
      timezone: string
      definition: WorkoutDefinition
    } | null
    progress: { completed: number; total: number } | null
    revisionNumber: number | null
    detailWindow: { startDate: string; endDate: string } | null
  }[]
  drafts: {
    id: string
    goalId: string | null
    goalName: string
    goalType?: GoalInput['type']
    planId: string | null
    state: string
    version: number
    resumable: boolean
    recoveryJson: string
  }[]
}
