import { renderProtectedPage } from '../protected-page'
import { PlansScreen } from './plans-screen'

export default async function Loading() {
  return renderProtectedPage(<PlansScreen loading />)
}
