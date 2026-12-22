import { LoadingRecovery } from '@/components/ui/Skeleton'
import { LoadingState } from '@/components/ui/States'
import styles from './page-loading.module.scss'

export function PageLoading() {
  return (
    <main className={styles.page}>
      <LoadingState label="Loading page..." />
      <LoadingRecovery />
    </main>
  )
}
