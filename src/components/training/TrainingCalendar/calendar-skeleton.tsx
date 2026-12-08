import type { CalendarQuery } from '@/lib/training-calendar'
import { SkeletonRegion } from '@/components/ui/Skeleton'
import calendar from './TrainingCalendar.module.scss'
import styles from './CalendarSkeleton.module.scss'

export function CalendarSkeleton({
  view = 'week',
  dayCount = view === 'month' ? 35 : 7,
  showToolbar = true,
}: {
  view?: CalendarQuery['view']
  dayCount?: number
  showToolbar?: boolean
}) {
  return (
    <div className={calendar.calendar} data-calendar-skeleton={view}>
      <SkeletonRegion label="Loading your training calendar…" showRecovery={false}>
        <div className={`${calendar.calendar} ${styles.content}`} aria-hidden="true">
          {showToolbar && (
            <div className={calendar.toolbar}>
              <div className={calendar.period}>
                <div className={calendar.navigation}>
                  <span className={styles.control} />
                  <span className={styles.today} />
                  <span className={styles.control} />
                </div>
                <span className={styles.period} />
              </div>
              <span className={styles.view} />
            </div>
          )}
          <div className={calendar.weekdays}>
            {Array.from({ length: 7 }, (_, index) => (
              <span className={styles.weekday} key={index} />
            ))}
          </div>
          <div className={calendar.days}>
            {Array.from({ length: dayCount }, (_, index) => (
              <div key={index} className={calendar.day} data-skeleton-day>
                <span className={styles.date} />
                {(index % 3 === 0 || view === 'week') && (
                  <div className={styles.session}>
                    <span className={styles.badge} />
                    <span className={styles.line} />
                    <span className={styles.shortLine} />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </SkeletonRegion>
    </div>
  )
}
