import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { isCurrentPrePlanObservation, projectPrePlanObservation } from './preplan-observation'

describe('assessment export projection', () => {
  const observation = {
    activityId: '00000000-0000-4000-8000-000000000701',
    startedAt: '2026-01-01T00:00:00.000Z',
    source: 'GARMIN' as const,
    durationSeconds: 600,
    durationBasis: 'timer' as const,
    elapsedDurationSeconds: 620,
    movingDurationSeconds: 590,
    distanceMeters: 1000,
    paceSecondsPerKm: 600,
    averageHrBpm: 140,
    maxHrBpm: 160,
    reliability: 'paired_observation' as const,
    splits: [{ index: 0, distanceMeters: 1000, durationSeconds: 600, averageHrBpm: 140 }],
  }
  it('compares only metrics that were shared', () => {
    const consent = { recordedActivityMetrics: true, activityHeartRate: false, recordedLaps: false }
    const issued = projectPrePlanObservation(observation, consent)
    expect(issued).toMatchObject({ averageHrBpm: null, maxHrBpm: null })
    expect(issued).not.toHaveProperty('splits')
    expect(
      projectPrePlanObservation({ ...observation, averageHrBpm: 150, splits: [] }, consent),
    ).toEqual(issued)
    expect(
      projectPrePlanObservation({ ...observation, distanceMeters: 1100 }, consent),
    ).not.toEqual(issued)
    expect(
      projectPrePlanObservation(observation, { ...consent, recordedActivityMetrics: false }),
    ).toBeUndefined()
  })
  it('includes lap and heart rate changes when selected', () => {
    const consent = { recordedActivityMetrics: true, activityHeartRate: true, recordedLaps: true }
    const issued = projectPrePlanObservation(observation, consent)
    expect(projectPrePlanObservation({ ...observation, averageHrBpm: 150 }, consent)).not.toEqual(
      issued,
    )
    expect(projectPrePlanObservation({ ...observation, splits: [] }, consent)).not.toEqual(issued)
  })
  it('uses the assessment timezone for the 14-day recency boundary', () => {
    const now = new Date('2026-01-16T15:30:00Z')
    expect(
      isCurrentPrePlanObservation(
        { ...observation, startedAt: '2026-01-02T15:00:00Z' },
        'Asia/Tokyo',
        now,
      ),
    ).toBe(true)
    expect(
      isCurrentPrePlanObservation(
        { ...observation, startedAt: '2026-01-02T14:59:00Z' },
        'Asia/Tokyo',
        now,
      ),
    ).toBe(false)
    expect(isCurrentPrePlanObservation(null, 'Asia/Tokyo', now)).toBe(false)
  })
})
