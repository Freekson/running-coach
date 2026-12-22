import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { fn } from 'storybook/test'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { RefreshCw } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { ToastProvider } from '@/components/ui/Toast'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { incrementalStreamIds } from '@/lib/garmin-incremental-sync'
import { AssessmentGarminSync } from './assessment-garmin-sync'
import styles from './assessment.module.scss'

const initial = {
  connection: 'connected' as const,
  streams: incrementalStreamIds.map((streamId) => ({
    streamId,
    status: 'idle' as const,
    reason: null,
    lastSuccessAt: null,
    retryAt: null,
  })),
}
const meta = {
  title: 'Goals/Assessment Garmin sync',
  component: AssessmentGarminSync,
  args: { initial, hasActivities: false },
  decorators: [
    (Story) => (
      <AppRouterContext.Provider
        value={{
          back: fn(),
          forward: fn(),
          push: fn(),
          replace: fn(),
          prefetch: fn(),
          refresh: fn(),
          bfcacheId: 'assessment-sync-story',
        }}
      >
        <ToastProvider>
          <Card className={styles.card}>
            <section className={styles.garmin}>
              <div className={styles.row}>
                <SectionHeading
                  icon={RefreshCw}
                  title="Garmin Sync"
                  subtitle="Sync after the session to record it."
                />
                <Story />
              </div>
            </section>
          </Card>
        </ToastProvider>
      </AppRouterContext.Provider>
    ),
  ],
} satisfies Meta<typeof AssessmentGarminSync>

export default meta
type Story = StoryObj<typeof meta>

export const Ready: Story = {}
export const Disconnected: Story = { args: { initial: { ...initial, connection: 'disconnected' } } }
export const ImportRequired: Story = {
  args: {
    initial: {
      ...initial,
      streams: initial.streams.map((stream) =>
        stream.streamId === 'activities'
          ? { ...stream, status: 'skipped', reason: 'INITIAL_IMPORT_REQUIRED' }
          : stream,
      ),
    },
  },
}
export const StatusUnavailable: Story = { args: { initial: null } }
export const Mobile: Story = { parameters: { viewport: { defaultViewport: 'mobile1' } } }
