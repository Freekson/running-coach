import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from '../plan-detail.module.scss'

export function PlanHistorySkeleton() {
  return (
    <SkeletonRegion as="main" label="Loading training plan" className={styles.screen}>
      <Skeleton shape="short" />
      <Skeleton shape="title" />
      <Skeleton />
      <Card className={`${styles.card} ${styles.planActions}`}>
        <div className={styles.planActionRow}>
          <div className={`${styles.planActionHeading} ${styles.planActionSkeleton}`}>
            <Skeleton shape="short" />
            <Skeleton />
          </div>
          <div className={styles.planActionControls}>
            <Skeleton shape="action" />
            <Skeleton shape="action" />
          </div>
        </div>
        <div className={`${styles.planActionRow} ${styles.planActionDivider}`}>
          <div className={`${styles.planActionHeading} ${styles.planActionSkeleton}`}>
            <Skeleton shape="short" />
            <Skeleton />
          </div>
          <div className={styles.planActionControls}>
            <Skeleton shape="action" />
            <Skeleton shape="action" />
          </div>
        </div>
      </Card>
      <Card className={styles.card}>
        <Skeleton shape="value" />
        <SkeletonFields count={3} />
      </Card>
      <Card className={styles.card}>
        <Skeleton shape="value" />
        {[1, 2, 3].map((i) => (
          <Skeleton shape="control" key={i} />
        ))}
      </Card>
      <Card className={styles.card}>
        <Skeleton shape="value" />
        <CalendarSkeleton />
      </Card>
    </SkeletonRegion>
  )
}
