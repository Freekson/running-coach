import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'
import { getBrowserTimezone } from '@/server/athlete/browser-timezone'
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { getEditableGoal, GoalReadOnlyError } from '@/server/goals/goals'
import { getPlanDraft } from '@/server/plans/drafts'
import { getAppUser } from '../../../access'
import { AccountUnavailable } from '../../../account-unavailable'

export default async function PlanExportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const { id } = await params
  if (!z.uuid().safeParse(id).success) notFound()
  try {
    await getEditableGoal(getOwnerContext(user), id, await getBrowserTimezone())
  } catch (error) {
    if (error instanceof OwnedResourceNotFoundError) notFound()
    if (error instanceof GoalReadOnlyError) redirect('/goals')
    throw error
  }
  const query = (await searchParams) ?? {}
  const selection = new URLSearchParams({ goalId: id })
  if (query.draftId !== undefined) {
    if (typeof query.draftId !== 'string' || !z.uuid().safeParse(query.draftId).success) notFound()
    selection.set('draftId', query.draftId)
    try {
      const draft = await getPlanDraft(getOwnerContext(user), query.draftId)
      if (draft.goalId !== id) notFound()
      if (draft.planId)
        redirect(
          `/training/plan/refresh?${new URLSearchParams({ planId: draft.planId, draftId: draft.id })}`,
        )
    } catch (error) {
      // Deleted or foreign drafts reach the wizard's recoverable unavailable state.
      if (!(error instanceof OwnedResourceNotFoundError)) throw error
    }
  }
  redirect(`/training/plan/new?${selection}`)
}
