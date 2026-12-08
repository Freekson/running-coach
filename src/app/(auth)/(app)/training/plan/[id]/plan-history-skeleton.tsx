import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from '../plan-detail.module.scss'

export function PlanHistorySkeleton() {
  return (
    <SkeletonRegion as="main" label="Loading plan history" className={styles.screen}>
      <Skeleton shape="short" />
      <Skeleton shape="title" />
      <Skeleton />
      <Card className={styles.card}>
        <SkeletonFields count={1} />
        <Skeleton shape="control" />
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
