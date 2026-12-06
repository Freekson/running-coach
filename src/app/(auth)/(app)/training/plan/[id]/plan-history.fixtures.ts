import type { PlanHistoryData } from './plan-history-screen'
import { wizardGoal, wizardSetup, wizardPreview } from '../new/plan-wizard.fixtures'

const initial = wizardPreview.preview.response
if (initial.mode !== 'initial') throw new Error('Expected an initial fixture')
export const currentVersionId = '00000000-0000-4000-8000-000000000502'
export const oldVersionId = '00000000-0000-4000-8000-000000000501'
export const historyFixture: PlanHistoryData = {
  planId: '00000000-0000-4000-8000-000000000500',
  currentRevisionId: currentVersionId,
  canUpdate: true,
  versions: [
    { id: currentVersionId, number: 2 },
    { id: oldVersionId, number: 1 },
  ],
  revision: {
    id: currentVersionId,
    number: 2,
    approvedAt: '2026-11-15T23:30:00.000Z',
    goalName: wizardGoal.name,
    macroPlan: initial.macroPlan,
    detailWindow: initial.detailWindow,
    constraints: { ...wizardSetup.constraints, timezone: 'Asia/Tokyo' },
    workouts: initial.workouts,
    today: initial.detailWindow.startDate,
    downloadJson: JSON.stringify({ revisionId: currentVersionId, revisionNumber: 2, ...initial }),
  },
}
const oldWorkouts = historyFixture.revision.workouts.map((workout) => ({
  ...workout,
  definition: { ...workout.definition, name: 'Earlier saved easy run' },
}))
export const historicalFixture: PlanHistoryData = {
  ...historyFixture,
  revision: {
    ...historyFixture.revision,
    id: oldVersionId,
    number: 1,
    workouts: oldWorkouts,
    downloadJson: JSON.stringify({
      revisionId: oldVersionId,
      revisionNumber: 1,
      ...initial,
      workouts: oldWorkouts,
    }),
  },
}
