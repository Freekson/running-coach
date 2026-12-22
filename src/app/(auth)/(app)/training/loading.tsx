import { renderProtectedPage } from '../protected-page'
import { PageLoading } from '../page-loading'

export default async function TrainingLoading() {
  return renderProtectedPage(<PageLoading />)
}
