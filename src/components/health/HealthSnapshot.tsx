'use client'

import {
  ArrowRight,
  BedDouble,
  Heart,
  HeartPulse,
  Info,
  MoonStar,
  type LucideIcon,
} from 'lucide-react'
import Link from 'next/link'
import { InlineSkeleton, Skeleton } from '@/components/ui/Skeleton'
import { Card } from '@/components/ui/Card'
import { SectionHeading } from '@/components/ui/SectionHeading'
import type { HealthReading, HealthSnapshotData } from '@/lib/health-snapshot'
import { formatLocalDateTime } from '@/lib/local-time'
import { useClientReady } from '@/lib/use-client-ready'
import { useAthleteTimezone } from '@/lib/use-athlete-timezone'
import { formatLocalDate } from '@/lib/local-date-format'
import styles from './health-snapshot.module.scss'

function localDay(instant: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant))
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

function Measurement({
  label,
  reading,
  unit,
  format,
  asOfInstant,
  checked,
  failedDate,
  compact = false,
  state = 'ready',
  icon: Icon,
}: {
  label: string
  reading: HealthReading | null
  unit: string
  format: (value: number) => string
  asOfInstant: string
  checked: boolean
  failedDate?: string | null
  compact?: boolean
  state?: 'ready' | 'loading' | 'unavailable'
  icon?: LucideIcon
}) {
  const emptyLabel =
    state === 'loading'
      ? 'Loading…'
      : state === 'unavailable'
        ? 'Unavailable'
        : failedDate
          ? 'Request failed'
          : checked
            ? 'No data'
            : 'Not checked yet'
  const explanation =
    state === 'loading'
      ? 'Loading saved health data'
      : state === 'unavailable'
        ? 'Saved health data could not be loaded. Try again.'
        : failedDate
          ? `Garmin could not check ${formatLocalDate(failedDate, 'en-US')}; retry the saved sync`
          : checked
            ? 'No verified measurement available'
            : 'Sync health data to check'
  const stale = reading
    ? Date.parse(`${localDay(asOfInstant, reading.timezone)}T12:00:00Z`) -
        Date.parse(`${reading.date}T12:00:00Z`) >
      7 * 86_400_000
    : false
  return (
    <div className={styles.measurement}>
      <dt>
        {Icon && <Icon size={20} strokeWidth={2} aria-hidden="true" focusable="false" />}
        {label}
      </dt>
      <dd>
        {state === 'loading' ? (
          <Skeleton shape="value" />
        ) : reading ? (
          `${format(reading.value)}${unit ? ` ${unit}` : ''}`
        ) : compact ? (
          <>
            <span className={styles.emptyValue} aria-hidden="true">
              —
            </span>
            <span className={styles.visuallyHidden}>{explanation}</span>
          </>
        ) : (
          emptyLabel
        )}
      </dd>
      {!compact && (
        <p>
          {state === 'loading' ? (
            <InlineSkeleton />
          ) : reading ? (
            `${formatLocalDate(reading.date, 'en-US')} · Garmin${stale ? ' · Older reading' : ''}`
          ) : (
            explanation
          )}
        </p>
      )}
      {compact && (
        <p>
          {state === 'loading' ? (
            <InlineSkeleton />
          ) : reading ? (
            stale ? (
              'Older reading'
            ) : null
          ) : (
            emptyLabel
          )}
        </p>
      )}
      {!compact && reading && <p>Date timezone: {reading.timezone} (inferred)</p>}
    </div>
  )
}

/** Reusable dated summary for Health now and Dashboard in RUN-43. */
export function HealthSnapshot({
  data,
  asOfInstant,
  failedSleepDate,
  variant = 'default',
  loading = false,
}: {
  data: HealthSnapshotData | null
  asOfInstant: string
  failedSleepDate?: string | null
  variant?: 'default' | 'compact'
  loading?: boolean
}) {
  const timezone = useAthleteTimezone()
  const clientReady = useClientReady()
  const state = loading ? 'loading' : data ? 'ready' : 'unavailable'
  return (
    <Card
      as="section"
      className={`${styles.card} ${variant === 'compact' ? styles.compact : ''}`}
      aria-labelledby="health-snapshot-heading"
    >
      <SectionHeading
        icon={variant === 'compact' ? Heart : HeartPulse}
        id="health-snapshot-heading"
        title={variant === 'compact' ? 'Health snapshot' : 'Latest health measurements'}
        subtitle={variant === 'compact' ? 'Latest available' : 'Garmin daily health data'}
      />
      {loading && (
        <span role="status" className={styles.visuallyHidden}>
          Loading saved health data
        </span>
      )}
      <dl className={styles.grid} aria-busy={loading || undefined}>
        <Measurement
          label={variant === 'compact' ? 'Resting HR' : 'Resting heart rate'}
          reading={loading ? null : (data?.restingHr ?? null)}
          unit="bpm"
          format={(value) => String(value)}
          asOfInstant={asOfInstant}
          checked={data?.restingHrChecked ?? false}
          state={state}
          compact={variant === 'compact'}
          icon={variant === 'compact' ? HeartPulse : undefined}
        />
        <Measurement
          label={variant === 'compact' ? 'Sleep' : 'Sleep duration'}
          reading={loading ? null : (data?.sleep ?? null)}
          unit=""
          format={(value) => {
            const minutes = Math.round(value / 60_000)
            return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
          }}
          asOfInstant={asOfInstant}
          checked={data?.sleepChecked ?? false}
          state={state}
          failedDate={failedSleepDate}
          compact={variant === 'compact'}
          icon={variant === 'compact' ? BedDouble : undefined}
        />
        {variant === 'compact' && (
          <Measurement
            label="Sleep Score"
            reading={loading ? null : (data?.sleepScore ?? null)}
            unit="/100"
            format={String}
            asOfInstant={asOfInstant}
            checked={data?.sleepChecked ?? false}
            failedDate={failedSleepDate}
            state={state}
            compact
            icon={MoonStar}
          />
        )}
      </dl>
      {variant !== 'compact' && (
        <p className={styles.note}>
          {data?.lastUpdatedAt ? (
            <>
              Last Garmin health check:{' '}
              {clientReady ? (
                (formatLocalDateTime(data.lastUpdatedAt, timezone ?? undefined) ??
                'Time unavailable')
              ) : (
                <InlineSkeleton />
              )}
            </>
          ) : (
            'No Garmin health check yet.'
          )}
        </p>
      )}
      {variant === 'compact' && (
        <footer className={styles.footer}>
          <p>
            <Info size={20} strokeWidth={2} aria-hidden="true" focusable="false" />
            Latest health metrics from Garmin. View full trends in Health.
          </p>
          {loading ? (
            <span className={styles.loadingLink}>
              Open Health{' '}
              <ArrowRight size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            </span>
          ) : (
            <Link href={state === 'unavailable' ? '/' : '/health'}>
              {state === 'unavailable' ? 'Try again' : 'Open Health'}{' '}
              <ArrowRight size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            </Link>
          )}
        </footer>
      )}
    </Card>
  )
}
