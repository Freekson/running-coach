'use client'

import type { GoalStatus } from '@/lib/goal-progress'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { GoalView } from './goal-view'
import styles from './goals.module.scss'

export const statusLabels: Record<GoalStatus, string> = {
  ACTIVE: 'Active',
  ACHIEVED: 'Achieved',
  ARCHIVED: 'Archived',
}

export function goalStatus(goal: GoalView): GoalStatus {
  return goal.archived ? 'ARCHIVED' : (goal.progress?.status ?? 'ACTIVE')
}

function duration(seconds: number) {
  const rounded = Math.ceil(seconds)
  const minutes = Math.floor(rounded / 60)
  return `${minutes >= 60 ? `${Math.floor(minutes / 60)}:` : ''}${String(minutes % 60).padStart(2, '0')}:${String(rounded % 60).padStart(2, '0')}`
}

export function GoalProgressContent({ goal }: { goal: GoalView }) {
  const locale = useBrowserLocale()
  const progress = goal.progress
  if (!progress) return <p className={styles.progressNote}>Progress unavailable</p>
  const cumulative = goal.type === 'VOLUME' || goal.type === 'CONSISTENCY'
  const targetSeconds = goal.targetTime
    ? goal.targetTime.split(':').reduce((total, part) => total * 60 + Number(part), 0)
    : null
  return (
    <div className={styles.progressContent}>
      {cumulative ? (
        <>
          <div className={styles.progressHeading}>
            <p className={styles.metric}>
              <strong>
                {goal.type === 'VOLUME'
                  ? new Intl.NumberFormat('en', { maximumFractionDigits: 3 }).format(
                      progress.distanceMeters / 1000,
                    )
                  : (progress.completedWeeks ?? 0)}
              </strong>
              <span>
                /{' '}
                {goal.type === 'VOLUME'
                  ? `${goal.distanceKm} km`
                  : goal.durationWeeks
                    ? `${goal.durationWeeks} weeks`
                    : 'duration not set'}
              </span>
            </p>
            <strong className={styles.percent}>{progress.percent}%</strong>
          </div>
          <progress
            className={styles.progressBar}
            max={100}
            value={progress.percent ?? 0}
            aria-label={`${goal.name} progress`}
          />
          <p className={styles.progressNote}>
            {goal.type === 'VOLUME'
              ? 'Distance completed in the visible measurement period (excluding runs before goal creation).'
              : goal.durationWeeks
                ? `Weekly target: ${goal.sessionsPerWeek} runs for ${goal.durationWeeks} consecutive weeks.`
                : 'Choose a duration in weeks to evaluate achievement.'}
          </p>
          {goal.type === 'VOLUME' && goal.elevationGainM && (
            <p className={styles.progressNote}>
              {progress.elevationGainM} / {goal.elevationGainM} m elevation gain
            </p>
          )}
        </>
      ) : goal.type === 'PERFORMANCE' ? (
        <>
          <div className={styles.performanceMetric}>
            <div>
              <p className={styles.progressNote}>Best recorded</p>
              <p className={styles.metric}>
                <strong>
                  {progress.bestTimeSeconds === null
                    ? 'No result'
                    : duration(progress.bestTimeSeconds)}
                </strong>
              </p>
            </div>
            <div className={styles.targetMetric}>
              <p className={styles.progressNote}>Target</p>
              <strong>{targetSeconds === null ? 'No time set' : duration(targetSeconds)}</strong>
            </div>
          </div>
          <p className={styles.progressNote}>
            {progress.bestTimeSeconds === null
              ? 'Awaiting a qualifying run started after goal creation'
              : targetSeconds === null
                ? 'Set a target time to measure achievement'
                : progress.achieved
                  ? 'Target time achieved'
                  : `${duration(progress.bestTimeSeconds - targetSeconds)} to improve`}
          </p>
        </>
      ) : (
        <>
          <p className={styles.metric}>
            <strong>{progress.achieved ? 'Completed' : 'Not completed'}</strong>
          </p>
          <p className={styles.progressNote}>
            {progress.achieved
              ? 'Qualifying run recorded'
              : 'Awaiting a qualifying run started after goal creation'}
          </p>
        </>
      )}
      <p className={styles.window}>
        {!progress.from ? (
          <>Tracking start unavailable</>
        ) : progress.from > progress.through ? (
          <>Measurement starts {formatLocalDate(progress.from, locale)}</>
        ) : (
          <>
            {progress.from !== progress.through && <>{formatLocalDate(progress.from, locale)} – </>}
            {formatLocalDate(progress.through, locale)}
          </>
        )}
      </p>
      {goal.needsMeasurementRepair && (
        <p className={styles.progressNote}>
          Edit this legacy consistency goal to choose a weekly target and duration. Achievement is
          unavailable until you confirm them.
        </p>
      )}
      {goal.type === 'PERFORMANCE' && !goal.targetTime && (
        <p className={styles.progressNote}>
          Edit this legacy performance goal to set a target time. Achievement is unavailable until
          you confirm it.
        </p>
      )}
      {progress.surfaceUnknownRunCount > 0 && (
        <p className={styles.progressNote}>
          {progress.surfaceUnknownRunCount}{' '}
          {progress.surfaceUnknownRunCount === 1 ? 'run excluded' : 'runs excluded'}: surface
          unknown.
        </p>
      )}
    </div>
  )
}
