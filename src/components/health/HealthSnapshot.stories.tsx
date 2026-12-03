import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { Button } from '@/components/ui/Button'
import { HealthSnapshot } from './HealthSnapshot'

const meta = {
  title: 'Athlete/Health snapshot',
  component: HealthSnapshot,
  args: {
    asOfInstant: '2026-11-08T12:00:00.000Z',
    data: {
      restingHr: null,
      sleep: null,
      restingHrChecked: false,
      sleepChecked: false,
      lastUpdatedAt: null,
    },
  },
} satisfies Meta<typeof HealthSnapshot>

export default meta
type Story = StoryObj<typeof meta>

export const NoData: Story = {}
export const DashboardNotChecked: Story = { args: { variant: 'compact' } }
export const DashboardNoData: Story = {
  args: {
    variant: 'compact',
    data: { ...meta.args.data, restingHrChecked: true, sleepChecked: true },
  },
}
export const DashboardUnavailable: Story = { args: { variant: 'compact', data: null } }
export const DashboardLoading: Story = { args: { variant: 'compact', data: null, loading: true } }
export const DashboardRequestFailed: Story = {
  args: { variant: 'compact', failedSleepDate: '2026-11-07' },
}
export const DashboardZeroSleep: Story = {
  args: {
    variant: 'compact',
    data: {
      ...meta.args.data,
      sleepChecked: true,
      sleep: { value: 0, date: '2026-11-08', timezone: 'UTC', fetchedAt: '2026-11-08T08:00:00Z' },
      sleepScore: {
        value: 0,
        date: '2026-11-08',
        timezone: 'UTC',
        fetchedAt: '2026-11-08T08:00:00Z',
      },
    },
  },
}
export const DashboardPreview: Story = {
  args: {
    variant: 'compact',
    data: {
      restingHr: {
        value: 52,
        date: '2026-11-07',
        timezone: 'UTC',
        fetchedAt: '2026-11-08T08:00:00.000Z',
      },
      sleep: {
        value: 25_200_000,
        date: '2026-11-08',
        timezone: 'UTC',
        fetchedAt: '2026-11-08T08:00:00.000Z',
      },
      sleepScore: {
        value: 83,
        date: '2026-11-08',
        timezone: 'UTC',
        fetchedAt: '2026-11-08T08:00:00.000Z',
      },
      restingHrChecked: true,
      sleepChecked: true,
      lastUpdatedAt: '2026-11-08T08:00:00.000Z',
    },
  },
}

const transitionStates = ['Not checked', 'Loading', 'Unavailable', 'No data', 'Populated'] as const

function DashboardStateTransitions() {
  const [state, setState] = useState<(typeof transitionStates)[number]>('Not checked')
  return (
    <div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 'var(--action-gap)',
          marginBottom: 'var(--action-gap)',
        }}
      >
        {transitionStates.map((value) => (
          <Button
            key={value}
            variant="secondary"
            aria-pressed={state === value}
            onClick={() => setState(value)}
          >
            {value}
          </Button>
        ))}
      </div>
      <HealthSnapshot
        variant="compact"
        asOfInstant={meta.args.asOfInstant}
        loading={state === 'Loading'}
        data={
          state === 'Unavailable'
            ? null
            : state === 'Populated'
              ? (DashboardPreview.args?.data ?? null)
              : {
                  ...meta.args.data,
                  restingHrChecked: state === 'No data',
                  sleepChecked: state === 'No data',
                }
        }
      />
    </div>
  )
}

export const DashboardFooterWrapping: Story = {
  render: () => <DashboardStateTransitions />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await canvasElement.ownerDocument.fonts.ready
    const card = canvas.getByRole('region', { name: 'Health snapshot' })
    const mobile = canvasElement.ownerDocument.defaultView?.matchMedia('(max-width: 600px)').matches
    const widths = mobile
      ? [288, 343, 378, 388, 398, 408, 480, 569]
      : [378, 388, 398, 408, 480, 569]
    for (const width of widths) {
      card.style.width = `min(100%, ${width}px)`
      await userEvent.click(canvas.getByRole('button', { name: 'Not checked' }))
      const height = card.getBoundingClientRect().height
      for (const state of transitionStates.slice(1)) {
        await userEvent.click(canvas.getByRole('button', { name: state }))
        await expect(canvas.getByRole('button', { name: state })).toHaveAttribute(
          'aria-pressed',
          'true',
        )
        await expect(Math.abs(card.getBoundingClientRect().height - height)).toBeLessThan(1)
      }
    }
    card.style.removeProperty('width')
  },
}

export const DatedMeasurements: Story = {
  args: {
    data: {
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
    },
  },
}

export const OlderReading: Story = {
  args: {
    data: {
      restingHr: {
        value: 55,
        date: '2026-10-01',
        timezone: 'Europe/Kyiv',
        fetchedAt: '2026-10-02T08:00:00.000Z',
      },
      sleep: null,
      restingHrChecked: true,
      sleepChecked: true,
      lastUpdatedAt: '2026-10-02T08:00:00.000Z',
    },
  },
}

export const SleepRequestFailed: Story = {
  args: {
    failedSleepDate: '2026-11-07',
    data: {
      restingHr: {
        value: 55,
        date: '2026-11-07',
        timezone: 'Asia/Tokyo',
        fetchedAt: '2026-11-09T07:59:06.000Z',
      },
      sleep: null,
      restingHrChecked: true,
      sleepChecked: false,
      lastUpdatedAt: '2026-11-09T07:59:06.000Z',
    },
  },
}
