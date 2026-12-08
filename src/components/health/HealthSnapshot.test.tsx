import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { HealthSnapshotData } from '@/lib/health-snapshot'
import { HealthSnapshot } from './HealthSnapshot'
import styles from './health-snapshot.module.scss'

const empty: HealthSnapshotData = {
  restingHr: null,
  sleep: null,
  restingHrChecked: false,
  sleepChecked: false,
  lastUpdatedAt: null,
}

it('renders the compact dashboard preview with verified sleep score and an Open Health link', () => {
  const markup = renderToStaticMarkup(
    <HealthSnapshot
      variant="compact"
      data={{
        ...empty,
        sleepChecked: true,
        sleepScore: {
          value: 83,
          date: '2026-11-07',
          timezone: 'UTC',
          fetchedAt: '2026-11-08T08:00:00Z',
        },
      }}
      asOfInstant="2026-11-08T12:00:00Z"
    />,
  )
  expect(markup).toContain('Health snapshot')
  expect(markup).toContain('Resting HR')
  expect(markup).toContain('83 /100')
  expect(markup).not.toContain('2026-11-07')
  expect(markup).not.toContain('Date timezone')
  expect(markup).not.toContain('Last Garmin health check')
  expect(markup).toContain('lucide-heart-pulse')
  expect(markup).toContain('lucide-bed-double')
  expect(markup).toContain('lucide-moon-star')
  expect(markup).toContain('href="/health"')
})

it.each([
  {
    name: 'never checked',
    data: empty,
    status: 'Not checked yet',
    explanation: 'Sync health data to check',
    loading: false,
  },
  {
    name: 'checked empty',
    data: { ...empty, restingHrChecked: true, sleepChecked: true },
    status: 'No data',
    explanation: 'No verified measurement available',
    loading: false,
  },
  {
    name: 'unavailable',
    data: null,
    status: 'Unavailable',
    explanation: 'Saved health data could not be loaded',
    loading: false,
  },
  {
    name: 'loading',
    data: null,
    status: 'Loading…',
    explanation: 'Loading saved health data',
    loading: true,
  },
])(
  'keeps three neutral placeholders with truthful descriptions when $name',
  ({ data, status, explanation, loading }) => {
    const markup = renderToStaticMarkup(
      <HealthSnapshot
        data={data}
        asOfInstant="2026-11-08T12:00:00Z"
        variant="compact"
        loading={loading}
      />,
    )
    expect(markup.match(/<dd>/g)).toHaveLength(3)
    if (!loading)
      expect(markup.match(new RegExp(`class="${styles.emptyValue}"`, 'g'))).toHaveLength(3)
    if (!loading) expect(markup).toContain('aria-hidden="true">—</span>')
    if (!loading) expect(markup).toContain(status)
    expect(markup).toContain(explanation)
    expect(markup).not.toContain('0 bpm')
    expect(markup).not.toContain('0 /100')
    if (loading) {
      expect(markup).toContain('aria-busy="true"')
      expect(markup).not.toContain('<a ')
    }
    if (data === null && !loading) expect(markup).toContain('href="/"')
  },
)

it('preserves measured zero sleep and sleep score alongside a missing HR', () => {
  const zero = { value: 0, date: '2026-11-08', timezone: 'UTC', fetchedAt: '2026-11-08T08:00:00Z' }
  const markup = renderToStaticMarkup(
    <HealthSnapshot
      data={{ ...empty, sleep: zero, sleepScore: zero, sleepChecked: true }}
      asOfInstant="2026-11-08T12:00:00Z"
      variant="compact"
    />,
  )
  expect(markup).toContain('0 h 0 min')
  expect(markup).toContain('0 /100')
  expect(markup.match(new RegExp(`class="${styles.emptyValue}"`, 'g'))).toHaveLength(1)
})

it('explains failed sleep checks for both missing sleep metrics without hiding saved values', () => {
  const markup = renderToStaticMarkup(
    <HealthSnapshot
      data={empty}
      asOfInstant="2026-11-08T12:00:00Z"
      variant="compact"
      failedSleepDate="2026-11-07"
    />,
  )
  expect(markup.match(/Request failed/g)).toHaveLength(2)
  expect(markup.match(/Garmin could not check Nov 7, 2026/g)).toHaveLength(2)
  const saved = renderToStaticMarkup(
    <HealthSnapshot
      data={{
        ...empty,
        sleep: {
          value: 25_200_000,
          date: '2026-11-07',
          timezone: 'UTC',
          fetchedAt: '2026-11-08T08:00:00Z',
        },
      }}
      asOfInstant="2026-11-08T12:00:00Z"
      variant="compact"
      failedSleepDate="2026-11-07"
    />,
  )
  expect(saved).toContain('7 h 0 min')
})

function render(data: HealthSnapshotData, asOfInstant = '2026-11-08T12:00:00.000Z') {
  return renderToStaticMarkup(<HealthSnapshot data={data} asOfInstant={asOfInstant} />)
}

it('shows an honest empty state without unsupported metrics or import controls', () => {
  const markup = render(empty)
  expect(markup).toContain('Not checked yet')
  expect(markup).toContain('No Garmin health check yet')
  expect(markup).not.toContain('Update health data')
  expect(markup).not.toContain('Body Battery')
})

it('shows no data after a checked day with no verified values', () => {
  const markup = render({ ...empty, restingHrChecked: true, sleepChecked: true })
  expect(markup).toContain('No data')
  expect(markup).toContain('No verified measurement available')
})

it('distinguishes a failed sleep request from never checked and checked empty', () => {
  const markup = renderToStaticMarkup(
    <HealthSnapshot data={empty} asOfInstant="2026-11-09T08:00:00Z" failedSleepDate="2026-11-07" />,
  )
  expect(markup).toContain('Request failed')
  expect(markup).toContain('Garmin could not check Nov 7, 2026')
  expect(markup).not.toContain('No verified measurement available')
})

it('shows each measured date, source, unit and last successful update', () => {
  const markup = render({
    restingHr: {
      value: 53,
      date: '2026-11-07',
      timezone: 'Europe/Kyiv',
      fetchedAt: '2026-11-08T08:00:00.000Z',
    },
    sleep: {
      value: 25_200_000,
      date: '2026-11-06',
      timezone: 'Europe/Kyiv',
      fetchedAt: '2026-11-08T08:00:00.000Z',
    },
    restingHrChecked: true,
    sleepChecked: true,
    lastUpdatedAt: '2026-11-08T08:00:00.000Z',
  })
  expect(markup).toContain('53 bpm')
  expect(markup).toContain('7 h 0 min')
  expect(markup).toContain('Nov 7, 2026 · Garmin')
  expect(markup).toContain('Nov 6, 2026 · Garmin')
  expect(markup).toContain('Date timezone: Europe/Kyiv (inferred)')
  expect(markup).toContain('Last Garmin health check:')
  expect(markup).toContain('aria-hidden="true"')
  expect(markup).not.toContain('Loading local time')
})

it('marks an old reading across the athlete-local midnight', () => {
  const markup = render(
    {
      ...empty,
      restingHr: {
        value: 54,
        date: '2026-11-01',
        timezone: 'Asia/Tokyo',
        fetchedAt: '2026-11-01T08:00:00.000Z',
      },
      restingHrChecked: true,
    },
    '2026-11-08T15:30:00.000Z',
  )
  expect(markup).toContain('Older reading')
})
