import { z } from 'zod'
import type { GoalInput } from './goals'
import { addHealthDays } from './health-history'

export const runningBackgroundSchema = z.enum([
  'new_runner',
  'returning_runner',
  'currently_training',
  'unknown',
])
export type RunningBackground = z.infer<typeof runningBackgroundSchema>
export type FeasibilityGoal = Pick<
  GoalInput,
  'type' | 'distanceMeters' | 'targetTimeSeconds' | 'targetCount' | 'measurementWindow'
>
export type FeasibilityContext = {
  today: string
  background: RunningBackground
  evidence: {
    coverage: 'sufficient' | 'partial' | 'absent' | 'unknown'
    recentRuns: number
    longestRunMeters: number | null
    weeklyDistanceMeters: number | null
    weeklyRuns: number | null
    fastestPaceSecondsPerKm: number | null
    pairedHeartRateBpm: number | null
    lapCount: number
    recentToOlderDistanceRatio: number | null
    recentWeeksWithRuns?: number
    daysSinceLastRecordedRun?: number | null
    daysSinceLastRecordedActivity?: number | null
  }
  constraints?: {
    eventDate?: string | null
    startDate?: string | null
    sessionsPerWeek: number
    availableWeekdays: number[]
    maxSessionMinutes?: number | null
  }
}
export const goalFeasibilitySchema = z.object({
  rulesVersion: z.literal('goal-feasibility-v1'),
  status: z.enum(['allowed', 'caution', 'blocked', 'insufficient_evidence']),
  message: z.string(),
  confidence: z.enum(['low', 'moderate', 'high']),
  assessmentRecommendation: z
    .enum(['not_indicated', 'optional_easy_session', 'revise_goal_first'])
    .optional(),
  reasons: z.array(z.string()),
  requiredPaceSecondsPerKm: z.number().positive().nullable(),
  progression: z.array(z.string()),
  alternatives: z.array(
    z.object({
      label: z.string(),
      kind: z.enum(['starter', 'later_date', 'frequency']),
      distanceMeters: z.number().positive().optional(),
      targetDate: z.string().optional(),
      targetCount: z.number().int().positive().optional(),
    }),
  ),
})
export type GoalFeasibility = z.infer<typeof goalFeasibilitySchema>

/** Only explicitly allowlisted, structured server feedback may reach the form. */
export class GoalFeasibilityFeedbackError extends Error {
  constructor(public readonly assessment: GoalFeasibility) {
    super(assessment.message)
  }
}

export function isConfirmedNovice(context: FeasibilityContext) {
  return context.background === 'new_runner'
}

export const assessmentInactivityDays = 14

export function hasRecentRecordedActivity(context: FeasibilityContext) {
  const e = context.evidence
  const days = e.daysSinceLastRecordedActivity ?? e.daysSinceLastRecordedRun
  if (days !== undefined && days !== null)
    return Number.isFinite(days) && days >= 0 && days <= assessmentInactivityDays
  // Older callers may only have a count within the rolling recent window.
  return (
    e.daysSinceLastRecordedActivity === undefined &&
    e.daysSinceLastRecordedRun === undefined &&
    e.recentRuns > 0
  )
}

/** Assess training evidence without inventing a target distance or Goal. */
export function evaluateRunningFitnessReadiness(context: FeasibilityContext): GoalFeasibility {
  const e = context.evidence
  const limited = e.recentRuns < 3
  return {
    rulesVersion: 'goal-feasibility-v1',
    status: limited ? 'insufficient_evidence' : 'allowed',
    message: limited
      ? 'Recent running evidence is limited. Start conservatively and review progress as records become available.'
      : 'Build gradually from recorded training and review progress as new evidence becomes available.',
    confidence:
      e.recentRuns >= 6 && e.coverage === 'sufficient' ? 'high' : limited ? 'low' : 'moderate',
    assessmentRecommendation: hasRecentRecordedActivity(context)
      ? 'not_indicated'
      : 'optional_easy_session',
    reasons: limited ? ['limited_history'] : [],
    requiredPaceSecondsPerKm: null,
    progression: [
      'Build gradually from recorded recent training.',
      'Missing records do not establish zero training or beginner status.',
    ],
    alternatives: [],
  }
}

// Fastest published benchmarks, reviewed 2026-12-05. This shared product
// boundary allows 1% faster times, not a prediction of any athlete's fitness.
// Sources, interpolation and maintenance: docs/goal-feasibility.md.
const runningPerformanceBenchmarks = [
  [60, 6.34],
  [100, 9.58],
  [200, 19.19],
  [400, 43.03],
  [800, 100.91],
  [1000, 131.83],
  [1500, 206],
  [1609.344, 222.66],
  [2000, 283.13],
  [3000, 437.55],
  [5000, 755.36],
  [10000, 1571],
  [21097.5, 3411],
  [42195, 7170],
  [50000, 9523],
  [100000, 21935],
] as const

function minimumSupportedRunTime(distanceMeters: number) {
  const allowance = 0.99
  const first = runningPerformanceBenchmarks[0]
  // Very short efforts retain the separate peak-speed sanity bound.
  if (distanceMeters < first[0]) return 0
  if (distanceMeters === first[0]) return first[1] * allowance
  for (let i = 1; i < runningPerformanceBenchmarks.length; i++) {
    const [upperDistance, upperTime] = runningPerformanceBenchmarks[i]
    if (distanceMeters > upperDistance) continue
    const [lowerDistance, lowerTime] = runningPerformanceBenchmarks[i - 1]
    const fraction =
      Math.log(distanceMeters / lowerDistance) / Math.log(upperDistance / lowerDistance)
    return lowerTime * (upperTime / lowerTime) ** fraction * allowance
  }
  // Beyond the benchmarks, retain the fastest 100 km pace rather than inventing
  // an increasingly restrictive ultra-endurance prediction.
  const [lastDistance, lastTime] = runningPerformanceBenchmarks.at(-1)!
  return (distanceMeters / lastDistance) * lastTime * allowance
}

/** Product guardrails, not a medical assessment. See docs/goal-feasibility.md. */
export function evaluateGoalFeasibility(
  goal: FeasibilityGoal,
  context: FeasibilityContext,
): GoalFeasibility {
  const e = context.evidence
  const confidence =
    e.recentRuns >= 6 && e.coverage === 'sufficient'
      ? 'high'
      : e.recentRuns >= 3
        ? 'moderate'
        : 'low'
  const pace =
    goal.distanceMeters && goal.targetTimeSeconds
      ? goal.targetTimeSeconds / (goal.distanceMeters / 1000)
      : null
  const result: GoalFeasibility = {
    rulesVersion: 'goal-feasibility-v1',
    status: 'allowed',
    confidence,
    assessmentRecommendation: 'not_indicated',
    message:
      'This target is compatible with the available context. Progress remains subject to ongoing review.',
    reasons: [],
    requiredPaceSecondsPerKm: pace,
    progression: [
      'Build gradually from recorded recent training; do not compress progression to meet the event date.',
      'Missing records do not establish zero training or beginner status.',
    ],
    alternatives: [],
  }
  const blocked = (reason: string, message: string) => {
    result.status = 'blocked'
    result.assessmentRecommendation = 'revise_goal_first'
    result.reasons.push(reason)
    result.message = message
    return result
  }
  const caution = (
    reason: string,
    message = 'This target requires a substantial increase in training. Consider a longer preparation period.',
  ) => {
    result.status = 'caution'
    result.reasons.push(reason)
    result.message = message
  }
  const schedule = context.constraints
  if (goal.type === 'PERFORMANCE' && goal.targetTimeSeconds === null)
    return blocked(
      'performance_target',
      'Set a target time for this performance Goal before creating or updating a Plan.',
    )
  if (schedule?.eventDate && !['COMPLETION', 'PERFORMANCE'].includes(goal.type))
    return blocked(
      'event_objective',
      'A dated race or event applies to completion or performance Plans. Volume and consistency Goals use measurement windows.',
    )
  if (
    schedule &&
    (!Number.isInteger(schedule.sessionsPerWeek) ||
      schedule.sessionsPerWeek < 1 ||
      schedule.sessionsPerWeek > 7 ||
      schedule.availableWeekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
      new Set(schedule.availableWeekdays).size < schedule.sessionsPerWeek)
  )
    return blocked(
      'schedule_capacity',
      'Choose 1–7 sessions per week and at least that many available training days.',
    )
  const periodDate = context.constraints?.eventDate ?? context.today
  const year = Number(periodDate.slice(0, 4))
  const periodDays =
    goal.measurementWindow === 'WEEK'
      ? 7
      : goal.measurementWindow === 'MONTH'
        ? new Date(Date.UTC(year, Number(periodDate.slice(5, 7)), 0)).getUTCDate()
        : (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000
  if (goal.type === 'CONSISTENCY') {
    if (goal.targetCount === null || goal.targetCount < 1 || goal.targetCount > periodDays)
      return blocked(
        'one_session_per_day',
        'Choose a run count that fits one session per day: 1–7 runs for a weekly goal.',
      )
    const weeklyRuns = (goal.targetCount * 7) / periodDays
    let scheduledCapacity = periodDays
    if (schedule) {
      if (goal.measurementWindow === 'WEEK') scheduledCapacity = schedule.sessionsPerWeek
      else {
        const firstDate =
          goal.measurementWindow === 'MONTH'
            ? `${periodDate.slice(0, 7)}-01`
            : `${periodDate.slice(0, 4)}-01-01`
        const weeks = new Map<string, number>()
        for (let day = 0; day < periodDays; day++) {
          const date = addHealthDays(firstDate, day)
          const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
          if (!schedule.availableWeekdays.includes(weekday)) continue
          const week = addHealthDays(date, -((weekday + 6) % 7))
          weeks.set(week, (weeks.get(week) ?? 0) + 1)
        }
        scheduledCapacity = [...weeks.values()].reduce(
          (sum, days) => sum + Math.min(days, schedule.sessionsPerWeek),
          0,
        )
      }
    }
    if (schedule && goal.targetCount > scheduledCapacity) {
      result.alternatives.push({
        kind: 'frequency',
        label: 'Match the available training schedule',
        targetCount: Math.max(1, scheduledCapacity),
      })
      return blocked(
        'goal_schedule_mismatch',
        'The requested run frequency exceeds your training schedule. Adjust the goal or available training days.',
      )
    }
    if (context.background === 'new_runner' && weeklyRuns > 3) {
      caution(
        'beginner_frequency',
        'Allow recovery days between early sessions. Consider starting with up to 3 runs per week.',
      )
      result.alternatives.push({
        kind: 'frequency',
        label: 'Start with 3 runs per week',
        targetCount: Math.max(1, Math.floor((3 * periodDays) / 7)),
      })
    }
  }
  // Deliberately generous unit/speed sanity bound, not an elite performance predictor.
  if (pace !== null && pace < 1000 / 15)
    return blocked(
      'target_units',
      'Check the distance and target time. This combination exceeds the supported running-speed range (54 km/h).',
    )
  if (
    goal.type === 'PERFORMANCE' &&
    goal.distanceMeters !== null &&
    goal.targetTimeSeconds !== null &&
    goal.targetTimeSeconds < minimumSupportedRunTime(goal.distanceMeters)
  )
    return blocked(
      'performance_range',
      'This target time is faster than the supported human-performance range for this distance. Increase the target time or check the distance.',
    )
  const preparationStart =
    context.constraints?.startDate && context.constraints.startDate > context.today
      ? context.constraints.startDate
      : context.today
  const days = context.constraints?.eventDate
    ? Math.round(
        (Date.parse(`${context.constraints?.eventDate}T00:00:00Z`) -
          Date.parse(`${preparationStart}T00:00:00Z`)) /
          86400000,
      )
    : null
  if (days !== null && days < 0)
    return blocked(
      'past_deadline',
      'Choose a future event date, or leave the date open while building toward this goal.',
    )
  const distance = goal.distanceMeters ?? 0
  // A reported novice with substantial contradictory recorded capacity is not
  // forced into a novice timetable. Missing history alone never confirms novice.
  const novice = isConfirmedNovice(context)
  const relevantCapacity =
    e.recentRuns >= 3 && (e.longestRunMeters ?? 0) >= Math.min(distance * 0.8, 30000)
  const minimumDays = distance >= 40000 ? 182 : distance >= 20000 ? 112 : distance >= 10000 ? 63 : 0
  const weeklyVolume = goal.type === 'VOLUME' ? (distance * 7) / periodDays : null
  if (novice) {
    result.progression.push(
      'Start with easy run–walk sessions and recovery days; build toward shorter completion goals before longer endurance or speed targets.',
    )
    result.progression.push(
      'In the initial detail window, do not exceed 10 km of known running distance per session or 30 km per week. These are generous upper guardrails, not starter training recommendations.',
    )
    if (
      (goal.type === 'COMPLETION' &&
        distance >= 5000 &&
        (distance > 5000 || (days !== null && days < 63))) ||
      (goal.type === 'PERFORMANCE' && distance >= 3000) ||
      (weeklyVolume !== null && weeklyVolume > 15000)
    ) {
      result.alternatives.push({
        kind: 'starter',
        label: 'Build toward 5 km first',
        distanceMeters: 5000,
      })
    }
    if (
      !relevantCapacity &&
      goal.type !== 'VOLUME' &&
      goal.type !== 'CONSISTENCY' &&
      days !== null &&
      minimumDays > 0 &&
      days < minimumDays
    ) {
      result.alternatives.push({
        kind: 'later_date',
        label: 'Choose a later event date',
        targetDate: addHealthDays(preparationStart, minimumDays),
      })
      return blocked(
        'beginner_preparation',
        'This timeframe does not allow enough preparation based on your current running background. Choose a later date or start with a shorter-distance goal.',
      )
    }
    if (
      days !== null &&
      days < 63 &&
      ((weeklyVolume !== null &&
        weeklyVolume > Math.max(30000, (e.weeklyDistanceMeters ?? 0) * 1.25)) ||
        (goal.type === 'PERFORMANCE' &&
          distance >= 3000 &&
          pace !== null &&
          pace < 240 &&
          (!relevantCapacity ||
            e.fastestPaceSecondsPerKm === null ||
            pace < e.fastestPaceSecondsPerKm * 0.9)))
    )
      return blocked(
        'beginner_near_term_load',
        'Start with a gradual run–walk plan or allow a longer preparation period before this workload.',
      )
    if (
      (['COMPLETION', 'PERFORMANCE'].includes(goal.type) && distance >= 10000) ||
      (weeklyVolume !== null && weeklyVolume > 15000) ||
      (pace !== null && pace < 360)
    )
      caution('beginner_progression')
  }
  if (
    (weeklyVolume !== null &&
      e.weeklyDistanceMeters !== null &&
      weeklyVolume > Math.max(10000, e.weeklyDistanceMeters * 2)) ||
    (['COMPLETION', 'PERFORMANCE'].includes(goal.type) &&
      distance > 10000 &&
      e.longestRunMeters !== null &&
      distance > e.longestRunMeters * 2 &&
      days !== null &&
      days < 56) ||
    (pace !== null && e.fastestPaceSecondsPerKm !== null && pace < e.fastestPaceSecondsPerKm * 0.8)
  )
    caution('substantial_progression')
  if (context.background === 'returning_runner')
    caution(
      'returning_after_break',
      'Build back gradually after a break. Older recorded training may not represent your current capacity.',
    )
  if (
    e.recentToOlderDistanceRatio !== null &&
    e.recentToOlderDistanceRatio > 1.5 &&
    days !== null &&
    days < 28
  )
    caution(
      'recent_load_increase',
      'Recorded volume has recently increased. Allow recovery and avoid adding another sharp increase.',
    )
  if (result.status === 'allowed' && e.recentRuns < 3) {
    result.status = 'insufficient_evidence'
    result.message =
      context.background === 'unknown'
        ? 'There is not enough recent running evidence to assess this target confidently. Missing records do not mean you are a beginner.'
        : 'Recent running evidence is limited. Use your reported background to start conservatively and review progress as records become available.'
    result.reasons.push('limited_history')
  }
  if (!hasRecentRecordedActivity(context)) {
    result.assessmentRecommendation = 'optional_easy_session'
    result.progression.push(
      'Consider an optional short, controlled easy run or run–walk assessment, not an all-out test. A single result cannot waive hard goal restrictions or justify rapid progression. Re-evaluate later revisions with additional recorded evidence.',
    )
  }
  return result
}
