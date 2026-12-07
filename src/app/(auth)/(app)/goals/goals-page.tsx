import 'server-only'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'

import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'
import { Card } from '@/components/ui/Card'
import { ButtonLink } from '@/components/ui/Button'
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { getEditableGoal, GoalReadOnlyError, getGoalsSnapshot } from '@/server/goals/goals'
import { getAppUser } from '../access'
import { AccountUnavailable } from '../account-unavailable'
import { GoalsController } from './goals-controller'
import { readGoalFeasibilityContext } from '@/server/goals/feasibility'
import styles from './goals.module.scss'

export async function renderGoalsPage(editor?: 'create' | { id: string }) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const browserTimezone = await getBrowserTimezone()
  const owner = getOwnerContext(user)
  if (typeof editor === 'object' && !z.uuid().safeParse(editor.id).success) notFound()
  let goals, initialEditor, feasibilityContext
  try {
    ;[goals, initialEditor, feasibilityContext] = await Promise.all([
      getGoalsSnapshot(owner, browserTimezone),
      typeof editor === 'object'
        ? getEditableGoal(owner, editor.id, browserTimezone)
        : Promise.resolve(editor),
      readGoalFeasibilityContext(owner, undefined, {
        browserTimezone,
        goalId: typeof editor === 'object' ? editor.id : undefined,
      }),
    ])
  } catch (error) {
    if (error instanceof OwnedResourceNotFoundError) notFound()
    if (error instanceof GoalReadOnlyError) redirect('/goals')
    return (
      <main className={styles.screen}>
        <h1>Goals</h1>
        <Card>
          <h2>Goals unavailable</h2>
          <p>Please try again. Your saved goals have not changed.</p>
          <ButtonLink href="/goals" variant="secondary">
            Try again
          </ButtonLink>
        </Card>
      </main>
    )
  }
  return (
    <main>
      <GoalsController
        snapshot={goals}
        editor={initialEditor}
        feasibilityContext={feasibilityContext}
      />
    </main>
  )
}
