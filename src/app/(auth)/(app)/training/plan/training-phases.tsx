'use client'

import { ChevronDown, Layers } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { PlanContent } from '@/schemas/plan-content.v1'
import styles from './training-phases.module.scss'

export function TrainingPhases({
  phases,
  today,
  headingId,
  description,
}: {
  phases: PlanContent['macroPlan']['phases'][number][]
  today?: string
  headingId: string
  description?: string
}) {
  const locale = useBrowserLocale()
  const dates = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
  return (
    <>
      <div className={styles.heading}>
        <SectionHeading icon={Layers} title="Training phases" id={headingId} iconVariant="plain" />
        <span className={styles.count}>
          {phases.length} {phases.length === 1 ? 'phase' : 'phases'}
        </span>
      </div>
      {description && <p>{description}</p>}
      <ol className={styles.phases} aria-labelledby={headingId}>
        {phases.map((phase, index) => {
          const current =
            'startDate' in phase && !!today && phase.startDate <= today && today <= phase.endDate
          const header = (
            <>
              <span className={styles.number} aria-hidden="true">
                {index + 1}
              </span>
              <span className={styles.copy}>
                <span className={styles.titleRow}>
                  <span className={styles.title}>{phase.label}</span>
                  {current && (
                    <Badge tone="success" className={styles.currentBadge}>
                      Current
                    </Badge>
                  )}
                </span>
                <span className={styles.dates}>
                  {'startDate' in phase
                    ? dates.formatRange(
                        new Date(`${phase.startDate}T00:00:00Z`),
                        new Date(`${phase.endDate}T00:00:00Z`),
                      )
                    : phase.estimatedDuration
                      ? `Estimated ${phase.estimatedDuration.minWeeks}–${phase.estimatedDuration.maxWeeks} weeks`
                      : 'Estimate unavailable'}
                </span>
              </span>
            </>
          )
          return (
            <li key={index} className={current ? styles.current : undefined}>
              {phase.notes.trim() || 'readinessCriteria' in phase ? (
                <details className={styles.phase} open={current}>
                  <summary className={styles.summary}>
                    {header}
                    <ChevronDown
                      className={styles.chevron}
                      size={20}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </summary>
                  <p className={styles.notes}>
                    {phase.notes}
                    {'readinessCriteria' in phase && <> · {phase.readinessCriteria}</>}
                  </p>
                </details>
              ) : (
                <div className={styles.phase}>
                  <div className={styles.summary}>{header}</div>
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </>
  )
}
