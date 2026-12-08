import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from './athlete-settings.module.scss'

export function SettingsSkeleton() {
  return (
    <SkeletonRegion as="main" label="Loading settings" className={styles.page}>
      <header className={styles.pageHeader}>
        <Skeleton shape="title" />
        <Skeleton shape="action" />
      </header>
      {[4, 3, 2, 2, 2].map((count, index) => (
        <Card key={index} className={styles.section}>
          <Skeleton shape="value" />
          <div className={styles.fields}>
            {Array.from({ length: count }, (_, i) => (
              <div className={styles.choiceField} key={i}>
                <Skeleton shape="short" />
                <Skeleton shape="control" />
              </div>
            ))}
          </div>
          <Skeleton shape="short" />
        </Card>
      ))}
    </SkeletonRegion>
  )
}
