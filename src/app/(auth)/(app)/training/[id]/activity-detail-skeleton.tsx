import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from './activity-detail.module.scss'

export function ActivityDetailSkeleton() {
  return (
    <SkeletonRegion as="main" label="Loading saved activity" className={styles.page}>
      <Skeleton shape="short" />
      <Skeleton shape="title" />
      <Card className={styles.summaryCard}>
        <div className={styles.workoutHeader}>
          <Skeleton shape="circle" />
          <Skeleton shape="title" />
        </div>
        <div className={styles.primaryMetrics}>
          {Array.from({ length: 6 }, (_, i) => (
            <div className={styles.skeletonMetric} key={i}>
              <Skeleton shape="short" />
              <Skeleton shape="value" />
            </div>
          ))}
        </div>
      </Card>
      <Skeleton shape="control" />
      <div className={styles.overviewGrid}>
        {[1, 2].map((i) => (
          <Card className={`${styles.chartCard} ${styles.panel}`} key={i}>
            <Skeleton shape="value" />
            <Skeleton shape="chart" />
          </Card>
        ))}
      </div>
    </SkeletonRegion>
  )
}
