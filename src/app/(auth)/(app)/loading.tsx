import { renderProtectedPage } from './protected-page'
import { PageLoading } from './page-loading'

export default async function Loading() {
  return renderProtectedPage(<PageLoading />)
}
