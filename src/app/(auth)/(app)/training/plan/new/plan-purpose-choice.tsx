'use client'

import { Activity, Flag } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { SectionHeading } from '@/components/ui/SectionHeading'
import type { PlanPurposeKind } from '@/lib/plan-purpose'
import styles from './plan-purpose-choice.module.scss'

export function PlanPurposeChoice({ onChoose }: { onChoose: (kind: PlanPurposeKind) => void }) {
  return (
    <div className={styles.choices}>
      <Card as="section" className={styles.choice}>
        <SectionHeading
          icon={Activity}
          title="Improve running fitness"
          subtitle="Build your running fitness without a specific distance or finish date."
        />
        <Button variant="secondary" onClick={() => onChoose('RUNNING_FITNESS')}>
          Improve running fitness
        </Button>
      </Card>
      <Card as="section" className={styles.choice}>
        <SectionHeading
          icon={Flag}
          title="Train for a goal"
          subtitle="Choose a goal such as completing a distance or improving your time."
        />
        <Button variant="secondary" onClick={() => onChoose('GOAL')}>
          Train for a goal
        </Button>
      </Card>
    </div>
  )
}
