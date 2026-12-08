import { notFound } from 'next/navigation'
import { getAppUser } from '../access'
import { renderProtectedPage } from '../protected-page'
import { AdminSkeleton } from './admin-skeleton'

export default async function Loading() {
  const user = await getAppUser()
  if (user && user.role !== 'ADMIN') notFound()
  return renderProtectedPage(<AdminSkeleton />)
}
