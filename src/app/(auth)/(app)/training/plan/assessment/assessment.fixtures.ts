import type { PlanAssessmentView } from '@/lib/plan-assessment'

export const assessmentFixture: PlanAssessmentView = {
  planId: '00000000-0000-4000-8000-000000000001',
  revisionId: '00000000-0000-4000-8000-000000000002',
  workoutId: '00000000-0000-4000-8000-000000000003',
  active: true,
  selection: 'included',
  status: 'completed',
  result: {
    workoutId: '00000000-0000-4000-8000-000000000003',
    activityId: '00000000-0000-4000-8000-000000000004',
    source: 'GARMIN',
    startedAt: '2026-12-06T23:55:00Z',
    durationSeconds: 1200,
    durationBasis: 'timer',
    distanceMeters: 2100,
    paceSecondsPerKm: 1200 / 2.1,
    paceBasis: 'timer_distance',
    averageHrBpm: null,
    maxHrBpm: null,
    reliable: true,
    quality: ['missing_heart_rate'],
    splits: [
      {
        index: 0,
        distanceMeters: 1000,
        durationSeconds: 570,
        averageHrBpm: null,
        source: 'FIT lap',
      },
    ],
  },
  feedback: null,
  refinement: {
    available: true,
    stage: 'assessment',
    confidence: 'low',
    evidenceKey: 'a'.repeat(64),
    activityIds: ['00000000-0000-4000-8000-000000000004'],
    newRuns: 1,
    caution: false,
  },
}
