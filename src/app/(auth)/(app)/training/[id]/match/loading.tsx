import { renderProtectedPage } from '../../../protected-page'
import { MatchingSkeleton } from './matching-skeleton'

export default function Loading() {
  return renderProtectedPage(<MatchingSkeleton />)
}
