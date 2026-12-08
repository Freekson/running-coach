import { renderProtectedPage } from '../../../protected-page'
import { PlanHistorySkeleton } from './plan-history-skeleton'

export default async function Loading() {
  return renderProtectedPage(<PlanHistorySkeleton />)
}
