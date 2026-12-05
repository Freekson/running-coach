import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { Card } from '@/components/ui/Card'
import { renderProtectedPage } from '../../../protected-page'
import styles from '../new/plan-wizard.module.scss'

export default async function Loading() {
  return renderProtectedPage(
    <main className={styles.screen}>
      <h1>Saved plan revisions</h1>
      <Card className={styles.stack}>
        <h2>Saved schedule</h2>
        <CalendarSkeleton />
      </Card>
    </main>,
  )
}
