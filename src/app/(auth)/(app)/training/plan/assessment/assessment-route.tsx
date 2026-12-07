'use client'
import { useRouter } from 'next/navigation'
import type { PlanAssessmentView } from '@/lib/plan-assessment'
import { useMeasurementSystem } from '../../../measurement-system-provider'
import { keepCurrentPlanAction, saveWorkoutFeedbackAction } from './actions'
import { PlanAssessmentCard } from './assessment-card'

export function PlanAssessmentRoute({ data }: { data: PlanAssessmentView }) {
  const router = useRouter(),
    { system } = useMeasurementSystem()
  return (
    <PlanAssessmentCard
      data={data}
      system={system}
      actions={{ onSave: saveWorkoutFeedbackAction, onKeep: keepCurrentPlanAction }}
      onChanged={() => router.refresh()}
    />
  )
}
