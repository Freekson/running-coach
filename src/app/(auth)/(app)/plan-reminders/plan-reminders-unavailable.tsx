import { Card } from '@/components/ui/Card'
import { PlanReminderLink } from './plan-reminder-link'
import styles from './plan-reminders.module.scss'

export function PlanRemindersUnavailable() {
  return (
    <Card className={`${styles.banner} ${styles.unavailable}`} role="status">
      <p>Plan reminders are temporarily unavailable.</p>
      <div className={styles.actions}>
        <PlanReminderLink href="/training/plan/refresh">Review approved plans</PlanReminderLink>
      </div>
    </Card>
  )
}
