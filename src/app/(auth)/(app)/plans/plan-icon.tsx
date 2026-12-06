import { Activity, CalendarDays, Flag, Timer, TrendingUp } from 'lucide-react'
import type { GoalInput } from '@/lib/goals'
import styles from './plans.module.scss'
export function PlanIcon({ type }: { type?: GoalInput['type'] }) {
  const Icon =
    type === 'CONSISTENCY'
      ? Activity
      : type === 'VOLUME'
        ? TrendingUp
        : type === 'PERFORMANCE'
          ? Timer
          : type === 'COMPLETION'
            ? Flag
            : CalendarDays
  return (
    <span className={styles.iconTile}>
      <Icon size={20} strokeWidth={2} aria-hidden="true" />
    </span>
  )
}
