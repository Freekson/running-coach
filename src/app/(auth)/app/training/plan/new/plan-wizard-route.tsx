'use client'

import { PlanWizard } from './plan-wizard'
import type { GoalRecord } from '@/lib/goals'
import type { ApprovedPlanChoice } from '@/lib/plan-refresh'
import { GoalFeasibilityFeedbackError, type FeasibilityContext } from '@/lib/goal-feasibility'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import { saveGoalAction } from '../../../goals/actions'
import { goalInput } from '../../../goals/goal-view'
import {
  previewPlanExportAction,
  saveExportScheduleAction,
} from '../../../goals/[id]/export/actions'
import { previewPlanImportAction } from '../../../goals/[id]/import/actions'
import {
  openWizardDraftAction,
  openRefreshDraftAction,
  approveWizardPlanAction,
  previewRevisionPublicationAction,
  sendRevisionPublicationAction,
} from './actions'

export function PlanWizardRoute(props: {
  ownerId: string
  goals: GoalRecord[]
  initialGoalId?: string
  approvedPlans?: ApprovedPlanChoice[]
  refresh?: ApprovedPlanChoice
  feasibilityContext?: FeasibilityContext
}) {
  const locale = useBrowserLocale()
  return (
    <PlanWizard
      {...props}
      onOpen={
        props.refresh
          ? ({ goalId }) =>
              openRefreshDraftAction({
                goalId,
                planId: props.refresh!.id,
                expectedRevisionId: props.refresh!.revisionId,
              })
          : openWizardDraftAction
      }
      onExport={previewPlanExportAction}
      onSchedule={saveExportScheduleAction}
      onPreview={previewPlanImportAction}
      onApprove={approveWizardPlanAction}
      publication={{
        onPreview: previewRevisionPublicationAction,
        onSend: sendRevisionPublicationAction,
      }}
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
