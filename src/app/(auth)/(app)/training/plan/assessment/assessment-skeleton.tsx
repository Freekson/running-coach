import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from './assessment.module.scss'

export function AssessmentSkeleton() {
  return (
    <SkeletonRegion label="Loading assessment results">
      <Card className={styles.card}>
        <Skeleton shape="value" />
        <Skeleton />
        <Skeleton />
        <Skeleton shape="control" />
      </Card>
    </SkeletonRegion>
  )
}
