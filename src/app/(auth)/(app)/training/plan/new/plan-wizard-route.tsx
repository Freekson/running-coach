'use client'

import { PlanWizard } from './plan-wizard'
import type { GoalRecord } from '@/lib/goals'
import type { ApprovedPlanChoice } from '@/lib/plan-refresh'
import type { PlanDraftResume } from '@/lib/plan-export'
import { GoalFeasibilityFeedbackError, type FeasibilityContext } from '@/lib/goal-feasibility'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import { saveGoalAction } from '../../../goals/actions'
import { startAssessmentFromPlanningAction } from '../../../goals/[id]/assessment/actions'
import { goalInput } from '../../../goals/goal-view'
import {
  previewPlanExportAction,
  validatePlanExportAction,
  saveExportScheduleAction,
} from '../../../goals/[id]/export/actions'
import { previewPlanImportAction } from '../../../goals/[id]/import/actions'
import {
  openWizardDraftAction,
  openRefreshDraftAction,
  approveWizardPlanAction,
  recoverWizardApprovalAction,
} from './actions'

export function PlanWizardRoute(props: {
  ownerId: string
  goals: GoalRecord[]
  initialGoalId?: string
  initialPurpose?: 'RUNNING_FITNESS'
  resume?: PlanDraftResume
  approvedPlans?: ApprovedPlanChoice[]
  refresh?: ApprovedPlanChoice
  feasibilityContext?: FeasibilityContext
  assessmentAlreadyRecorded?: boolean
  assessmentWasSkipped?: boolean
  assessmentPending?: boolean
  assessmentStates?: {
    goalId: string | null
    assessmentId?: string
    recorded: boolean
    pending: boolean
    skipped?: boolean
  }[]
  returningFromAssessment?: boolean
}) {
  const locale = useBrowserLocale()
  return (
    <PlanWizard
      {...props}
      onStartAssessment={startAssessmentFromPlanningAction}
      onOpen={
        props.refresh
          ? ({ goalId }) =>
              openRefreshDraftAction({
                goalId,
                planId: props.refresh!.id,
                expectedRevisionId: props.refresh!.revisionId,
                ...(props.resume && goalId === props.resume.goalId
                  ? { draftId: props.resume.setup.draftId }
                  : {}),
              })
          : (input) =>
              openWizardDraftAction({
                ...input,
                ...(props.resume && input.goalId === props.resume.goalId
                  ? { draftId: props.resume.setup.draftId }
                  : {}),
              })
      }
      onExport={previewPlanExportAction}
      onValidateExport={validatePlanExportAction}
      onSchedule={saveExportScheduleAction}
      onPreview={previewPlanImportAction}
      onApprove={approveWizardPlanAction}
      onRecover={recoverWizardApprovalAction}
      onCreateGoal={async (fields) => {
        const result = await saveGoalAction(
          goalInput(fields),
          undefined,
          locale,
          fields.runningBackground,
        )
        if (!result.success) {
          if (result.feasibility) throw new GoalFeasibilityFeedbackError(result.feasibility)
          throw new Error(result.error)
        }
        return result.value
      }}
    />
  )
}
