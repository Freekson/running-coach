import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from './health-history-panel.module.scss'

export function HealthHistorySkeleton() {
  return (
    <SkeletonRegion label="Loading health history" className={styles.history}>
      <Card className={styles.trendCard}>
        <Skeleton shape="value" />
        <Skeleton shape="control" />
        <Skeleton shape="chart" />
      </Card>
      <div className={styles.summaryCards}>
        <Card className={styles.heartCard}>
          <Skeleton shape="value" />
          <Skeleton shape="chart" />
        </Card>
        <Card className={styles.nightCard}>
          <Skeleton shape="value" />
          <Skeleton shape="circle" />
          <Skeleton />
          <Skeleton shape="control" />
        </Card>
      </div>
    </SkeletonRegion>
  )
}
