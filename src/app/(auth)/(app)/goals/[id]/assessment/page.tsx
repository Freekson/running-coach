import { notFound, redirect } from 'next/navigation'
import { getOwnerContext } from '@/server/authorization/ownership'
import { getPrePlanAssessment } from '@/server/plans/assessment/preplan'
import { getAppUser } from '../../../access'
import { AccountUnavailable } from '../../../account-unavailable'

export default async function LegacyAssessmentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getAppUser()
  if (!user) return <AccountUnavailable />
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const assessment = await getPrePlanAssessment(getOwnerContext(user), id)
  const query = (await searchParams) ?? {}
  const paramsOut = new URLSearchParams()
  for (const [key, value] of Object.entries(query))
    if (typeof value === 'string') paramsOut.set(key, value)
  const suffix = paramsOut.size ? `?${paramsOut}` : ''
  if (!assessment) redirect(`/training/plan/new?goalId=${encodeURIComponent(id)}`)
  redirect(`/training/assessment/${assessment.id}${suffix}`)
}
