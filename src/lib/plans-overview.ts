import type { GoalInput } from './goals'
import type { PlanStatus } from './plan-lifecycle'
export type PlansOverview = {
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
