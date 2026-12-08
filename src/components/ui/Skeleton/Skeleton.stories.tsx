import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { Card } from '@/components/ui/Card'
import { ChartSkeleton, Skeleton, SkeletonFields, SkeletonRegion } from '.'

const meta = {
  title: 'UI/Skeleton',
  component: SkeletonRegion,
  args: { label: 'Loading saved profile', children: <SkeletonFields /> },
  parameters: {
    docs: {
      description: {
        component:
          'Loading announcements and the recovery control sit outside the busy content region. Leave a story open for 30 seconds to inspect the keyboard-accessible recovery state.',
      },
    },
  },
} satisfies Meta<typeof SkeletonRegion>
export default meta
type Story = StoryObj<typeof meta>
export const Form: Story = {}
export const WithoutRecovery: Story = { args: { showRecovery: false } }
export const Chart: Story = { render: () => <ChartSkeleton /> }
export const Cards: Story = {
  render: () => (
    <SkeletonRegion label="Loading plans">
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 18rem), 1fr))',
          gap: '1rem',
        }}
      >
        {[1, 2, 3].map((id) => (
          <Card key={id} style={{ display: 'grid', gap: '1rem', padding: 'var(--card-padding)' }}>
            <Skeleton shape="title" />
            <Skeleton shape="value" />
            <Skeleton />
            <Skeleton shape="control" />
          </Card>
        ))}
      </div>
    </SkeletonRegion>
  ),
}
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%' }}>
        <Story />
      </div>
    ),
  ],
}
