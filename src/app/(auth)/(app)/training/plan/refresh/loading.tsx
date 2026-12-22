import { renderProtectedPage } from '../../../protected-page'
import { PlanWizardSkeleton } from '../new/plan-wizard-skeleton'

export default async function Loading() {
  return renderProtectedPage(<PlanWizardSkeleton mode="update" />)
}
