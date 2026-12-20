import type { GoalInput } from './goals'
import type { PlanStatus } from './plan-lifecycle'
export type PlansOverview = {
  assessments: {
    goalId: string
    goalName: string
    goalType?: GoalInput['type']
    scheduledDate: string
    datePassed: boolean
    stage: 'scheduled' | 'record' | 'needs_attention' | 'ready'
    draftId: string | null
  }[]
  plans: {
    id: string
    goalId: string
    goalName: string
    goalType?: GoalInput['type']
    archived: boolean
    status: PlanStatus
    endedAt: string | null
    revisionId: string | null
    cleanup: 'kept' | 'pending' | 'finished'
    publication: 'unsent' | 'sent' | 'partial' | 'attention'
    nextSession: { name: string; date: string } | null
    revisionNumber: number | null
    detailWindow: { startDate: string; endDate: string } | null
  }[]
  drafts: {
    id: string
    goalId: string
    goalName: string
    goalType?: GoalInput['type']
    planId: string | null
    state: string
    version: number
    resumable: boolean
    recoveryJson: string
  }[]
}
