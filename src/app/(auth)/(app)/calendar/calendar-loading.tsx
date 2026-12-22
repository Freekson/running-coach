import { CalendarSkeleton } from '@/components/training/TrainingCalendar/calendar-skeleton'
import type { CalendarQuery } from '@/lib/training-calendar'
import styles from './calendar.module.scss'

export function CalendarLoading({
  view = 'month',
  dayCount,
}: {
  view?: CalendarQuery['view']
  dayCount?: number
}) {
  return (
    <div className={styles.calendar}>
      <header className={styles.header}>
        <h1>Training calendar</h1>
        <p>Plan your training, one local day at a time.</p>
      </header>
      <CalendarSkeleton view={view} dayCount={dayCount} />
    </div>
  )
}
