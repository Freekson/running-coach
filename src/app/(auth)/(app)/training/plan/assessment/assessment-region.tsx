import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { listAvailablePlanRefinements } from '@/server/plans/assessment/service'
import type { OwnerContext } from '@/server/authorization/ownership'
import styles from './assessment.module.scss'

export async function AssessmentRefinementRegion({ owner }: { owner: OwnerContext }) {
  try {
    const items = await listAvailablePlanRefinements(owner)
    return items.map(({ name, view }) => (
      <Card as="section" key={view.planId} className={styles.card}>
        <h2>Plan refinement available</h2>
        <p>
          {name}: review your matched assessment and subsequent recorded sessions. Your current plan
          stays unchanged until you approve a new version.
        </p>
        <div className={styles.actions}>
          <ButtonLink href={`/training/plan/${view.planId}#initial-assessment`}>
            Review assessment
          </ButtonLink>
          <ButtonLink href={`/training/plan/refresh?planId=${view.planId}`} variant="secondary">
            Update plan
          </ButtonLink>
        </div>
      </Card>
    ))
  } catch {
    return (
      <Card className={styles.card}>
        <h2>Assessment results unavailable</h2>
        <p>Your saved training plan is preserved.</p>
        <ButtonLink href="/" variant="secondary">
          Try again
        </ButtonLink>
      </Card>
    )
  }
}
