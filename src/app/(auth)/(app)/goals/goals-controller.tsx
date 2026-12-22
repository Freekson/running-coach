'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { startAssessmentFromPlanningAction } from './[id]/assessment/actions'
import { GoalFeasibilityFeedbackError, type FeasibilityContext } from '@/lib/goal-feasibility'
import type { GoalRecord } from '@/lib/goals'
import type { GoalSnapshot } from '@/lib/goal-snapshot'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import { useAthleteTimezoneReady } from '@/lib/use-athlete-timezone'
import { goalInput, goalView, type GoalFields } from './goal-view'
import { GoalsScreen } from './goals-screen'
import { GoalsSkeleton } from './goals-skeleton'
import {
  acceptGoalMutation,
  acceptGoalSnapshot,
  createGoalState,
  goalStateRecords,
} from './goal-state'
import {
  archiveGoalAction,
  deleteGoalAction,
  saveGoalAction,
  type GoalActionResult,
} from './actions'

export function GoalsController({
  snapshot,
  editor,
  feasibilityContext,
}: {
  snapshot: GoalSnapshot
  editor?: GoalRecord | 'create'
  feasibilityContext?: FeasibilityContext
}) {
  const router = useRouter()
  const locale = useBrowserLocale()
  const timezoneReady = useAthleteTimezoneReady(snapshot.goals[0]?.progress.timezone)
  const [state, setState] = useState(() => createGoalState(snapshot))
  if (state.received !== snapshot) {
    setState(acceptGoalSnapshot(state, snapshot))
  }
  async function mutate<T>(action: () => Promise<GoalActionResult<T>>) {
    const result = await action()
    if (!result.success) {
      if (result.feasibility) throw new GoalFeasibilityFeedbackError(result.feasibility)
      throw new Error(result.error)
    }
    return result
  }
  async function save(fields: GoalFields, id?: string) {
    const result = await mutate(() =>
      saveGoalAction(goalInput(fields), id, locale, fields.runningBackground),
    )
    setState((previous) => acceptGoalMutation(previous, result.value.id, result))
  }
  if (!timezoneReady) return <GoalsSkeleton />
  return (
    <GoalsScreen
      feasibilityContext={feasibilityContext}
      onStartAssessment={async (goalId) => {
        const result = await startAssessmentFromPlanningAction({ goalId, restartSkipped: true })
        if (!result.success) throw new Error(result.error)
        if ('assessmentId' in result.value)
          router.push(`/training/assessment/${result.value.assessmentId}`)
      }}
      key={state.base.ownerId}
      goals={goalStateRecords(state).map(goalView)}
      onSave={save}
      onArchive={async (id, archived) => {
        const result = await mutate(() => archiveGoalAction(id, archived))
        setState((previous) => acceptGoalMutation(previous, id, result))
      }}
      onDelete={async (id) => {
        const result = await mutate(() => deleteGoalAction(id))
        setState((previous) => acceptGoalMutation(previous, id, result))
      }}
      initialEditor={editor === 'create' ? 'create' : editor ? goalView(editor) : undefined}
      onEditorClose={() => {
        if (window.location.pathname !== '/goals') window.history.replaceState(null, '', '/goals')
      }}
    />
  )
}
