import type { FeasibilityContext } from './goal-feasibility'

export const unknownFeasibilityContext: FeasibilityContext = {
  today: '2026-12-05',
  background: 'unknown',
  evidence: {
    coverage: 'absent',
    recentRuns: 0,
    longestRunMeters: null,
    weeklyDistanceMeters: null,
    weeklyRuns: null,
    fastestPaceSecondsPerKm: null,
    pairedHeartRateBpm: null,
    lapCount: 0,
    recentToOlderDistanceRatio: null,
  },
}
