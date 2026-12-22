import { notFound } from 'next/navigation'
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { getPrePlanAssessmentById } from '@/server/plans/assessment/preplan'
import { getMeasurementSystem } from '@/server/athlete/profile'
import { getAppUser } from '../../../access'
import { AccountUnavailable } from '../../../account-unavailable'
import { AppShell } from '../../../app-shell'
import AssessmentPage from '../../../goals/[id]/assessment/assessment-page'

export default async function TrainingAssessmentPage({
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
  const owner = getOwnerContext(user)
  let assessment
  try {
    assessment = await getPrePlanAssessmentById(owner, id)
  } catch (error) {
    if (error instanceof OwnedResourceNotFoundError) notFound()
    throw error
  }
  const measurementSystem = await getMeasurementSystem(owner).catch(() => 'METRIC' as const)
  const content = await AssessmentPage({
    params: Promise.resolve({ id: assessment.goalId }),
    searchParams,
    selectedAssessment: assessment,
    measurementSystem,
  })
  return (
    <AppShell user={user} measurementSystem={measurementSystem}>
      {content}
    </AppShell>
  )
}
