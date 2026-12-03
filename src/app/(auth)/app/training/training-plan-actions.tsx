import { ButtonLink } from '@/components/ui/Button'
import styles from './training.module.scss'

export function TrainingPlanActions() {
  return (
    <div className={styles.planActions}>
      <ButtonLink href="/app/training/plan/new">Create training plan</ButtonLink>
      <ButtonLink href="/app/training/plan/refresh" variant="secondary">
        Refresh approved plan
      </ButtonLink>
    </div>
  )
}
