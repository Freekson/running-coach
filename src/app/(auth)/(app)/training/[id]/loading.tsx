import { renderProtectedPage } from '../../protected-page'
import { ActivityDetailSkeleton } from './activity-detail-skeleton'

export default async function ActivityDetailLoading() {
  return renderProtectedPage(<ActivityDetailSkeleton />)
}
