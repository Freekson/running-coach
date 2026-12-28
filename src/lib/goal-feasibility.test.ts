import { describe, expect, it } from 'vitest'
import {
  evaluateGoalFeasibility as evaluate,
  evaluateRunningFitnessReadiness,
  type FeasibilityContext,
  type FeasibilityGoal,
} from './goal-feasibility'

function evaluateGoalFeasibility(
  goal: FeasibilityGoal & { eventDate?: string | null },
  context: FeasibilityContext,
) {
  const { eventDate, ...objective } = goal
  return evaluate(objective, {
    ...context,
    today:
      !['COMPLETION', 'PERFORMANCE'].includes(goal.type) && eventDate ? eventDate : context.today,
    constraints: {
      sessionsPerWeek: 7,
      availableWeekdays: [0, 1, 2, 3, 4, 5, 6],
      ...context.constraints,
      eventDate: ['COMPLETION', 'PERFORMANCE'].includes(goal.type) ? eventDate : null,
    },
  })
}

const unknown: FeasibilityContext = {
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
const novice = { ...unknown, background: 'new_runner' as const }
const experienced: FeasibilityContext = {
  ...unknown,
  background: 'currently_training',
  evidence: {
    ...unknown.evidence,
    coverage: 'sufficient',
    recentRuns: 12,
    weeklyRuns: 5,
    weeklyDistanceMeters: 70000,
    longestRunMeters: 35000,
    fastestPaceSecondsPerKm: 240,
    pairedHeartRateBpm: 140,
    lapCount: 8,
  },
}
const marathon: FeasibilityGoal & { eventDate?: string | null } = {
  type: 'COMPLETION',
  distanceMeters: 42195,
  targetTimeSeconds: null,
  targetCount: null,
  measurementWindow: null,
  eventDate: '2026-12-12',
}

describe('general running fitness readiness', () => {
  it('requests an easy assessment when current training evidence is insufficient', () => {
    expect(evaluateRunningFitnessReadiness(unknown)).toMatchObject({
      status: 'insufficient_evidence',
      confidence: 'low',
      assessmentRecommendation: 'optional_easy_session',
      requiredPaceSecondsPerKm: null,
    })
  })

  it('uses sufficient current history without inventing a target', () => {
    expect(evaluateRunningFitnessReadiness(experienced)).toMatchObject({
      status: 'allowed',
      assessmentRecommendation: 'not_indicated',
      requiredPaceSecondsPerKm: null,
      alternatives: [],
    })
  })
})
describe('RUN-97 shared goal feasibility', () => {
  it('blocks planning for legacy Performance definitions until the owner sets a target time', () => {
    expect(
      evaluate({ ...marathon, type: 'PERFORMANCE', targetTimeSeconds: null }, unknown),
    ).toMatchObject({
      status: 'blocked',
      assessmentRecommendation: 'revise_goal_first',
      reasons: ['performance_target'],
    })
  })
  it('does not count the waiting period before a future Plan start as event preparation', () => {
    const result = evaluate(
      { ...marathon },
      {
        ...novice,
        constraints: {
          sessionsPerWeek: 3,
          availableWeekdays: [1, 3, 5],
          startDate: '2027-06-01',
          eventDate: '2027-06-08',
        },
      },
    )
    expect(result.reasons).toContain('beginner_preparation')
    expect(
      evaluate(marathon, {
        ...novice,
        constraints: { sessionsPerWeek: 3, availableWeekdays: [1, 3, 5], startDate: '2027-06-01' },
      }).status,
    ).not.toBe('blocked')
  })
  it('RUN-98 skips assessment for adequate current evidence, including returning and unknown backgrounds', () => {
    for (const background of ['unknown', 'returning_runner', 'currently_training'] as const) {
      const current = {
        ...experienced,
        background,
        evidence: {
          ...experienced.evidence,
          recentWeeksWithRuns: 3,
          daysSinceLastRecordedRun: 5,
          recentToOlderDistanceRatio: 0.8,
        },
      }
      expect(evaluateGoalFeasibility(marathon, current).assessmentRecommendation).toBe(
        'not_indicated',
      )
    }
  })
  it('does not request another assessment just because consistency or load is limited', () => {
    const current = { ...experienced, background: 'returning_runner' as const }
    expect(
      evaluateGoalFeasibility(marathon, {
        ...current,
        evidence: { ...current.evidence, daysSinceLastRecordedRun: 1, recentWeeksWithRuns: 1 },
      }).assessmentRecommendation,
    ).toBe('not_indicated')
    expect(
      evaluateGoalFeasibility(marathon, {
        ...current,
        evidence: {
          ...current.evidence,
          daysSinceLastRecordedRun: 1,
          recentToOlderDistanceRatio: 0.2,
        },
      }).assessmentRecommendation,
    ).toBe('not_indicated')
  })
  it.each([
    [0, 'not_indicated'],
    [1, 'not_indicated'],
    [14, 'not_indicated'],
    [15, 'optional_easy_session'],
    [null, 'optional_easy_session'],
  ] as const)('uses activity recency of %s days for assessment selection', (days, expected) => {
    const context = {
      ...unknown,
      evidence: { ...unknown.evidence, daysSinceLastRecordedActivity: days },
    }
    expect(evaluateGoalFeasibility(marathon, context).assessmentRecommendation).toBe(expected)
    expect(evaluateRunningFitnessReadiness(context).assessmentRecommendation).toBe(expected)
    expect(evaluateGoalFeasibility(marathon, context).status).toBe('insufficient_evidence')
  })
  it('blocks next-week marathon only for a confirmed novice and offers optional staged/later targets', () => {
    const result = evaluateGoalFeasibility(marathon, novice)
    expect(result.status).toBe('blocked')
    expect(result.reasons).toContain('beginner_preparation')
    expect(result.alternatives).toContainEqual({
      kind: 'starter',
      label: 'Build toward 5 km first',
      distanceMeters: 5000,
    })
    expect(result.alternatives.some((a) => a.kind === 'later_date')).toBe(true)
    expect(marathon.eventDate).toBe('2026-12-12')
  })
  it('does not infer beginner from missing or partial records', () => {
    expect(evaluateGoalFeasibility(marathon, unknown).status).toBe('insufficient_evidence')
    expect(
      evaluateGoalFeasibility(marathon, {
        ...unknown,
        evidence: { ...unknown.evidence, coverage: 'partial' },
      }).status,
    ).toBe('insufficient_evidence')
  })
  it('recommends only an optional easy assessment for insufficient evidence, never a substitute for blocked preparation', () => {
    expect(evaluateGoalFeasibility(marathon, unknown).assessmentRecommendation).toBe(
      'optional_easy_session',
    )
    expect(evaluateGoalFeasibility(marathon, experienced).assessmentRecommendation).toBe(
      'not_indicated',
    )
    const oneAssessment = {
      ...novice,
      evidence: {
        ...novice.evidence,
        recentRuns: 1,
        longestRunMeters: 3000,
        fastestPaceSecondsPerKm: 240,
        pairedHeartRateBpm: 140,
      },
    }
    const blocked = evaluateGoalFeasibility(marathon, oneAssessment)
    expect(blocked.status).toBe('blocked')
    expect(blocked.assessmentRecommendation).toBe('revise_goal_first')
    expect(blocked.reasons).toContain('beginner_preparation')
  })
  it('does not apply a universal minimum marathon horizon to experienced athletes', () => {
    expect(evaluateGoalFeasibility(marathon, experienced).status).toBe('allowed')
    expect(
      evaluateGoalFeasibility(marathon, { ...experienced, background: 'new_runner' }).status,
    ).not.toBe('blocked')
  })
  it('does not invent a date or block an undated ambitious novice goal', () => {
    const result = evaluateGoalFeasibility({ ...marathon, eventDate: null }, novice)
    expect(result.status).toBe('caution')
  })
  it.each([0, 8])('blocks %i weekly runs in the one-session-per-day model', (count) => {
    expect(
      evaluateGoalFeasibility(
        {
          ...marathon,
          type: 'CONSISTENCY',
          distanceMeters: null,
          targetCount: count,
          measurementWindow: 'WEEK',
        },
        experienced,
      ).status,
    ).toBe('blocked')
  })
  it('allows 1–7 weekly runs, warns without mandatory acknowledgement for novice frequency', () => {
    for (const targetCount of [1, 3, 7])
      expect(
        evaluateGoalFeasibility(
          {
            ...marathon,
            type: 'CONSISTENCY',
            distanceMeters: null,
            targetCount,
            measurementWindow: 'WEEK',
          },
          experienced,
        ).status,
      ).toBe('allowed')
    expect(
      evaluateGoalFeasibility(
        {
          ...marathon,
          type: 'CONSISTENCY',
          distanceMeters: null,
          targetCount: 5,
          measurementWindow: 'WEEK',
        },
        novice,
      ).status,
    ).toBe('caution')
  })
  it('uses available running days without treating sessions per week as a hard input', () => {
    const goal = {
      ...marathon,
      type: 'CONSISTENCY' as const,
      distanceMeters: null,
      targetCount: 3,
      measurementWindow: 'WEEK' as const,
    }
    expect(
      evaluateGoalFeasibility(goal, {
        ...experienced,
        constraints: { sessionsPerWeek: 1, availableWeekdays: [1, 3, 5] },
      }).status,
    ).toBe('allowed')
    expect(
      evaluateGoalFeasibility(
        { ...goal, targetCount: 4 },
        {
          ...experienced,
          constraints: { sessionsPerWeek: 7, availableWeekdays: [1, 3, 5] },
        },
      ).reasons,
    ).toContain('goal_schedule_mismatch')
  })
  it('handles leap/non-leap February and years without permitting two runs per day', () => {
    const goal = {
      ...marathon,
      type: 'CONSISTENCY' as const,
      distanceMeters: null,
      targetCount: 29,
      measurementWindow: 'MONTH' as const,
    }
    expect(evaluateGoalFeasibility({ ...goal, eventDate: '2027-02-28' }, experienced).status).toBe(
      'blocked',
    )
    expect(evaluateGoalFeasibility({ ...goal, eventDate: '2028-02-29' }, experienced).status).toBe(
      'allowed',
    )
  })
  it('distinguishes unit mistakes from demanding performance progression', () => {
    const goal = {
      ...marathon,
      type: 'PERFORMANCE' as const,
      distanceMeters: 5000,
      targetTimeSeconds: 1,
    }
    expect(evaluateGoalFeasibility(goal, experienced).reasons).toContain('target_units')
    const demanding = evaluateGoalFeasibility({ ...goal, targetTimeSeconds: 900 }, experienced)
    expect(demanding.status).toBe('caution')
    expect(demanding.requiredPaceSecondsPerKm).toBe(180)
    expect(evaluateGoalFeasibility({ ...goal, targetTimeSeconds: 900 }, novice).status).toBe(
      'blocked',
    )
  })
  it('computes pace from canonical metre distances for a mile-length performance target', () => {
    const result = evaluateGoalFeasibility(
      { ...marathon, type: 'PERFORMANCE', distanceMeters: 1609.344, targetTimeSeconds: 600 },
      experienced,
    )
    expect(result.requiredPaceSecondsPerKm).toBeCloseTo(372.8227, 4)
  })
  it('normalizes monthly volume before comparing it with weekly evidence', () => {
    expect(
      evaluateGoalFeasibility(
        { ...marathon, type: 'VOLUME', distanceMeters: 100000, measurementWindow: 'MONTH' },
        experienced,
      ).status,
    ).toBe('allowed')
    expect(
      evaluateGoalFeasibility(
        { ...marathon, type: 'VOLUME', distanceMeters: 100000, measurementWindow: 'WEEK' },
        novice,
      ).status,
    ).toBe('caution')
  })
  it.each(['unknown', 'new_runner', 'returning_runner', 'currently_training'] as const)(
    'blocks a 10-minute 5 km for %s, with or without a target date or recorded evidence',
    (background) => {
      for (const context of [unknown, experienced]) {
        for (const eventDate of [null, '2027-12-05']) {
          const result = evaluateGoalFeasibility(
            {
              ...marathon,
              type: 'PERFORMANCE',
              distanceMeters: 5000,
              targetTimeSeconds: 600,
              eventDate,
            },
            { ...context, background },
          )
          expect(result.status).toBe('blocked')
          expect(result.reasons).toContain('performance_range')
          expect(result.assessmentRecommendation).toBe('revise_goal_first')
        }
      }
    },
  )
  it.each([
    [100, 8],
    [400, 38],
    [800, 90],
    [1500, 180],
    [1609.344, 200],
    [3000, 360],
    [4900, 590],
    [5100, 610],
    [10000, 1200],
    [21097.5, 3000],
    [42195, 6000],
    [100000, 18000],
  ])(
    'rejects unsupported sustained performance at %s metres in %s seconds',
    (distanceMeters, targetTimeSeconds) => {
      expect(
        evaluateGoalFeasibility(
          { ...marathon, type: 'PERFORMANCE', distanceMeters, targetTimeSeconds, eventDate: null },
          experienced,
        ).reasons,
      ).toContain('performance_range')
    },
  )
  it.each([
    [100, 10],
    [200, 20],
    [400, 44],
    [800, 101],
    [1000, 132],
    [1500, 206],
    [1609.344, 223],
    [2000, 284],
    [3000, 438],
    [5000, 756],
    [10000, 1571],
    [21097.5, 3411],
    [42195, 7170],
    [50000, 9523],
    [100000, 21935],
  ])(
    'keeps published elite performances supported at %s metres',
    (distanceMeters, targetTimeSeconds) => {
      expect(
        evaluateGoalFeasibility(
          { ...marathon, type: 'PERFORMANCE', distanceMeters, targetTimeSeconds, eventDate: null },
          experienced,
        ).status,
      ).not.toBe('blocked')
    },
  )
  it('uses the documented performance allowance without rounding the decision to displayed pace', () => {
    const target = {
      ...marathon,
      type: 'PERFORMANCE' as const,
      distanceMeters: 5000,
      eventDate: null,
    }
    expect(evaluateGoalFeasibility({ ...target, targetTimeSeconds: 747 }, unknown).status).toBe(
      'blocked',
    )
    expect(evaluateGoalFeasibility({ ...target, targetTimeSeconds: 748 }, unknown).status).not.toBe(
      'blocked',
    )
    expect(evaluateGoalFeasibility({ ...target, targetTimeSeconds: 900 }, experienced).status).toBe(
      'caution',
    )
  })
  it('uses actual calendar slots rather than rounding a monthly frequency down to four weeks', () => {
    const goal: FeasibilityGoal & { eventDate?: string | null } = {
      ...marathon,
      type: 'CONSISTENCY',
      distanceMeters: null,
      targetCount: 5,
      measurementWindow: 'MONTH',
      eventDate: '2027-01-31',
    }
    const context = { ...experienced, constraints: { sessionsPerWeek: 1, availableWeekdays: [0] } }
    // January 2027 has five Sundays, each in a separate calendar week.
    expect(evaluateGoalFeasibility(goal, context).status).toBe('allowed')
    expect(evaluateGoalFeasibility({ ...goal, targetCount: 6 }, context).reasons).toContain(
      'goal_schedule_mismatch',
    )
  })
  it('uses the supplied local date rather than the 2–4 week detail horizon', () => {
    expect(evaluateGoalFeasibility({ ...marathon, eventDate: '2027-06-05' }, novice).status).toBe(
      'caution',
    )
    expect(
      evaluateGoalFeasibility({ ...marathon, eventDate: '2026-12-04' }, unknown).reasons,
    ).toContain('past_deadline')
  })
})
