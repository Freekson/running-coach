import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { Activity } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { AssessmentStart } from './assessment-start'
import styles from './assessment.module.scss'

const meta = {
  title: 'Goals/Assessment start',
  component: AssessmentStart,
  args: { goalId: 'example-goal', onStart: () => {} },
  render: (args) => (
    <main className={styles.screen}>
      <header className={styles.header}>
        <h1>Start your easy assessment</h1>
        <p>
          We have limited information about your current running level. An easy session will help
          shape your plan.
        </p>
      </header>
      <Card className={styles.card}>
        <SectionHeading icon={Activity} title="Your starting point" />
        <AssessmentStart {...args} />
      </Card>
    </main>
  ),
} satisfies Meta<typeof AssessmentStart>

export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const Mobile: Story = { parameters: { viewport: { defaultViewport: 'mobile1' } } }
