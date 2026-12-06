export type PlansOverview = {
  plans: {
    id: string
    goalId: string
    goalName: string
    archived: boolean
    revisionNumber: number | null
    detailWindow: { startDate: string; endDate: string } | null
  }[]
  drafts: {
    id: string
    goalId: string
    goalName: string
    planId: string | null
    state: string
    resumable: boolean
    recoveryJson: string
  }[]
}
