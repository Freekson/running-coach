import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import { Card } from '@/components/ui/Card'
import { renderProtectedPage } from '../../../protected-page'
import styles from '../plan-detail.module.scss'

export default async function Loading() {
  return renderProtectedPage(
    <main className={styles.screen}>
      <h1>Plan history</h1>
      <Card className={styles.card}>
        <h2>Saved schedule</h2>
        <CalendarSkeleton />
      </Card>
    </main>,
  )
}
