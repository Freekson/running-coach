import { Skeleton, SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'
import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { Card } from '@/components/ui/Card'
import wizard from './plan-wizard.module.scss'
import styles from './plan-wizard-skeleton.module.scss'

export function PlanSetupSkeleton() {
  return (
    <SkeletonRegion label="Preparing training setup" className={wizard.screen}>
      <Card className={wizard.stack}>
        <Skeleton shape="value" />
        <SkeletonFields count={4} />
        <Skeleton shape="short" />
        <Skeleton shape="control" />
        <Skeleton shape="action" />
      </Card>
    </SkeletonRegion>
  )
}

export function PlanReviewSkeleton() {
  return (
    <SkeletonRegion label="Checking training plan" className={wizard.screen}>
      <Card className={wizard.stack}>
        <Skeleton shape="value" />
        <SkeletonFields count={3} />
      </Card>
      <Card className={wizard.stack}>
        <Skeleton shape="value" />
        {[1, 2, 3].map((i) => (
          <Skeleton shape="control" key={i} />
        ))}
      </Card>
      <Card className={wizard.stack}>
        <Skeleton shape="value" />
        <CalendarSkeleton />
      </Card>
    </SkeletonRegion>
  )
}

export function PlanWizardSkeleton() {
  return (
    <SkeletonRegion
      as="main"
      className={`${wizard.screen} ${styles.page}`}
      label="Preparing training plan"
      showRecovery={false}
    >
      <div className={styles.loadingCenter} data-plan-wizard-skeleton>
        <span className="button__spinner" />
      </div>
    </SkeletonRegion>
  )
}
