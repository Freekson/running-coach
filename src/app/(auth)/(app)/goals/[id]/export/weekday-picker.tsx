'use client'

import { Button } from '@/components/ui/Button'
import styles from './plan-export.module.scss'

const days = [
  { value: 1, short: 'Mon', name: 'Monday' },
  { value: 2, short: 'Tue', name: 'Tuesday' },
  { value: 3, short: 'Wed', name: 'Wednesday' },
  { value: 4, short: 'Thu', name: 'Thursday' },
  { value: 5, short: 'Fri', name: 'Friday' },
  { value: 6, short: 'Sat', name: 'Saturday' },
  { value: 0, short: 'Sun', name: 'Sunday' },
]

export function WeekdayPicker({
  value,
  sessions,
  onChange,
}: {
  value: number[]
  sessions: number
  onChange: (days: number[]) => void
}) {
  return (
    <fieldset className={styles.weekdays} aria-describedby="weekdays-hint">
      <legend>
        <span>Available training days</span>
        <span className={styles.dayCount}>{value.length} selected</span>
      </legend>
      <div className={styles.weekdayOptions}>
        {days.map((day) => (
          <Button
            key={day.value}
            variant="secondary"
            aria-label={day.name}
            aria-pressed={value.includes(day.value)}
            onClick={() =>
              onChange(
                value.includes(day.value)
                  ? value.filter((item) => item !== day.value)
                  : [...value, day.value].sort((a, b) => a - b),
              )
            }
          >
            {day.short}
          </Button>
        ))}
      </div>
      <p id="weekdays-hint" className={styles.hint}>
        {value.length} {value.length === 1 ? 'day' : 'days'} available for{' '}
        {Number.isInteger(sessions) && sessions > 0 && sessions <= 7 ? sessions : 1} weekly{' '}
        {sessions === 1 ? 'session' : 'sessions'}.
      </p>
    </fieldset>
  )
}
