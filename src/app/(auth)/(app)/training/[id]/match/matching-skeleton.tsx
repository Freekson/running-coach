import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from './activity-matching.module.scss'

export function MatchingSkeleton() {
  return (
    <SkeletonRegion as="main" label="Loading activity matches" className={styles.page}>
      <Skeleton shape="short" />
      <Skeleton shape="title" />
      <Card className={styles.panel}>
        <Skeleton shape="value" />
        <Skeleton />
        <Skeleton />
        <Skeleton />
      </Card>
      <Card className={styles.panel}>
        <Skeleton shape="value" />
        <SkeletonFields count={1} />
        {[1, 2, 3].map((i) => (
          <Skeleton shape="control" key={i} />
        ))}
      </Card>
    </SkeletonRegion>
  )
}
