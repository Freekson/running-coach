import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { createNavigation, useRouter } from '@storybook/nextjs-vite/navigation.mock'
import { ToastProvider } from '@/components/ui/Toast'
import { IntervalsConnection } from './intervals-connection'

const meta = {
  title: 'Athlete/Intervals connection',
  component: IntervalsConnection,
  beforeEach: () => {
    // Storybook 9's App Router layout context predates Next 16.4's render tree.
    useRouter.mockReturnValue({ ...createNavigation({}), bfcacheId: 'b0' })
  },
  render: (args) => (
    <ToastProvider>
      <IntervalsConnection {...args} />
    </ToastProvider>
  ),
  args: {
    initial: { provider: 'INTERVALS', status: 'DISCONNECTED', createdAt: null, updatedAt: null },
  },
} satisfies Meta<typeof IntervalsConnection>
export default meta
type Story = StoryObj<typeof meta>

export const NotConfigured: Story = {}
export const Checking: Story = {
  beforeEach: () => {
    const previous = globalThis.fetch
    globalThis.fetch = () => new Promise(() => {})
    return () => {
      globalThis.fetch = previous
    }
  },
  args: {
    initial: {
      provider: 'INTERVALS',
      status: 'KEY_SAVED',
      createdAt: '2026-11-14T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    },
  },
}
export const Connected: Story = {
  args: {
    initial: {
      provider: 'INTERVALS',
      status: 'CONNECTED',
      createdAt: '2026-11-14T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    },
  },
}
export const RejectedKey: Story = {
  args: {
    initial: {
      provider: 'INTERVALS',
      status: 'ERROR',
      createdAt: '2026-11-14T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    },
  },
}
export const Narrow: Story = {
  ...Connected,
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
export const NarrowNotConfigured: Story = {
  decorators: Narrow.decorators,
}
