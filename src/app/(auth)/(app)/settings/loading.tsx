import { renderProtectedPage } from '../protected-page'
import { SettingsSkeleton } from './settings-skeleton'

export default function Loading() {
  return renderProtectedPage(<SettingsSkeleton />)
}
