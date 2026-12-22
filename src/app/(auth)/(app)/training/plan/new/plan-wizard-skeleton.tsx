import { Skeleton, SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'
import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { Card } from '@/components/ui/Card'
import { LoadingState } from '@/components/ui/States'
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

export function PlanWizardSkeleton({ mode = 'create' }: { mode?: 'create' | 'update' }) {
  const update = mode === 'update'
  return (
    <main className={`${wizard.screen} ${styles.page}`} data-plan-wizard-skeleton>
      <div className={`${wizard.topbar} ${styles.topbar}`} aria-hidden="true">
        <span className={styles.shortLine} />
        <span className={styles.shortLine} />
      </div>
      <header>
        <h1>{update ? 'Update training plan' : 'Create training plan'}</h1>
        <p>
          {update
            ? 'Update the next weeks from saved training context while preserving completed workouts and old versions.'
            : 'Choose your training focus and schedule to prepare a plan.'}
        </p>
      </header>
      <ol className={wizard.steps} aria-label="Plan creation steps">
        {[update ? 'Plan & window' : 'Focus & schedule', 'ChatGPT', 'Review & save'].map(
          (label, index) => (
            <li key={label}>
              {index + 1}. {label}
            </li>
          ),
        )}
      </ol>
      <SkeletonRegion label="Loading your plan draft...">
        <Card className={`${wizard.stack} ${styles.loadingCard}`}>
          <LoadingState label="Preparing your plan..." />
        </Card>
      </SkeletonRegion>
    </main>
  )
}
