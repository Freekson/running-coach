'use client'

import { PlanWizard } from './plan-wizard'
import type { GoalRecord } from '@/lib/goals'
import type { ApprovedPlanChoice } from '@/lib/plan-refresh'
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
  refresh?: ApprovedPlanChoice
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
        const result = await saveGoalAction(goalInput(fields), undefined, locale)
        if (!result.success) throw new Error(result.error)
        return result.value
      }}
    />
  )
}
