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
    <main className={`${wizard.screen} ${styles.page}`} data-plan-wizard-skeleton>
      <SkeletonRegion label="Loading your plan draft…">
        <div className={`${wizard.screen} ${styles.content}`} aria-hidden="true">
          <div className={wizard.topbar}>
            <span className={styles.shortLine} />
            <span className={styles.shortLine} />
          </div>
          <div className={styles.heading}>
            <span className={styles.title} />
            <span className={styles.line} />
          </div>
          <div className={styles.progress}>
            {Array.from({ length: 3 }, (_, index) => (
              <div className={styles.heading} key={index}>
                <span className={styles.bar} />
                <span className={styles.shortLine} />
              </div>
            ))}
          </div>
          <Card className={wizard.stack}>
            <span className={styles.sectionTitle} />
            <span className={styles.goal} />
          </Card>
          <Card className={wizard.stack}>
            <span className={styles.sectionTitle} />
            <div className={styles.fields}>
              {Array.from({ length: 4 }, (_, index) => (
                <div className={styles.heading} key={index} data-skeleton-field>
                  <span className={styles.shortLine} />
                  <span className={styles.control} />
                </div>
              ))}
            </div>
            <div className={styles.days}>
              <span className={styles.shortLine} />
              <div className={styles.weekdays}>
                {Array.from({ length: 7 }, (_, index) => (
                  <span key={index} className={styles.control} data-skeleton-weekday />
                ))}
              </div>
              <span className={styles.line} />
            </div>
          </Card>
          <Card className={wizard.stack}>
            <span className={styles.sectionTitle} />
            <span className={styles.shortLine} />
            <span className={styles.control} />
          </Card>
          <div className={wizard.setupFooter}>
            <span className={styles.shortLine} />
            <div className={wizard.actions}>
              <span className={styles.action} />
              <span className={styles.action} />
            </div>
          </div>
        </div>
      </SkeletonRegion>
    </main>
  )
}
