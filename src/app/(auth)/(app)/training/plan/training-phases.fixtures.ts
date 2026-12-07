import type { PlanContent } from '@/schemas/plan-content.v1'

export const trainingPhasesFixture: PlanContent['macroPlan']['phases'] = [
  {
    label: 'Assessment and gradual return',
    startDate: '2026-12-07',
    endDate: '2027-01-03',
    notes:
      'Start with the supplied controlled assessment. Review recorded results before progressing.',
  },
  {
    label: 'Aerobic foundation',
    startDate: '2027-01-04',
    endDate: '2027-01-31',
    notes: 'Review the planned weekly routine and recorded sessions.',
  },
  {
    label: 'Endurance development',
    startDate: '2027-02-01',
    endDate: '2027-02-28',
    notes: 'Follow the saved schedule and review changes before publishing.',
  },
  {
    label: '10 km preparation',
    startDate: '2027-03-01',
    endDate: '2027-03-28',
    notes: 'Keep the goal and upcoming workouts visible while reviewing progress.',
  },
  {
    label: 'Completion and consolidation',
    startDate: '2027-03-29',
    endDate: '2027-04-11',
    notes: 'Review completed sessions and the final plan outcome.',
  },
]
