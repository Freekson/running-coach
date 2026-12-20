import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { constraintsFixture, definitionFixture } from '../fixtures'
import { estimateWorkout } from '@/lib/workout-estimate'
import { observedAssessmentSchema } from '@/lib/plan-assessment'
import { prePlanAssessmentContextSchema } from '@/lib/plan-assessment'
import { mapWorkoutToIntervals } from '@/server/intervals/workout-mapping'
import {
  assertConservativeCalibration,
  initialAssessmentPrescription,
  validateInitialAssessment,
} from './policy'
import { observedAssessment } from './service'
import { PLAN_EXCHANGE_INSTRUCTIONS } from '../exchange/package'

vi.mock('server-only', () => ({}))

describe('RUN-98 controlled assessment policy', () => {
  it.each([5, 10, 20, 90])(
    'maps a bounded %i minute cap without invented pace or HR zones',
    (cap) => {
      const prescription = initialAssessmentPrescription(randomUUID(), '2090-01-01', {
        ...constraintsFixture,
        availableWeekdays: [1],
        maxSessionMinutes: cap,
      })
      expect(new Date(prescription.scheduledDate).getUTCDay()).toBe(1)
      expect(estimateWorkout(prescription.definition).durationSeconds).toMatchObject({
        min: Math.min(20, cap) * 60,
        max: Math.min(20, cap) * 60,
        incomplete: false,
      })
      const mapped = mapWorkoutToIntervals({
        workout: prescription.definition,
        schedule: { localDate: prescription.scheduledDate, timeZone: 'Asia/Tokyo' },
        externalId: 'run98-synthetic',
      })
      expect(mapped.requirements.runPaceConfiguration).toBe(false)
      expect(mapped.delivery.watch).toBe('UNVERIFIED')
      expect(mapped.event.description).toContain('Easy conversational running')
    },
  )
  it('does not infer run-walk from missing history and uses it for a confirmed novice', () => {
    const unknown = initialAssessmentPrescription(randomUUID(), '2090-01-01', constraintsFixture)
    const novice = initialAssessmentPrescription(randomUUID(), '2090-01-01', constraintsFixture, {
      runningBackground: 'new_runner',
    })
    expect(unknown.definition.name).toContain('running assessment')
    expect(JSON.stringify(unknown.definition)).not.toContain('walk recovery')
    expect(novice.definition.name).toContain('run walk')
    expect(JSON.stringify(novice.definition)).toContain('Easy walk recover fully')
    expect(JSON.stringify(novice.definition)).toContain('slow down walk or stop whenever needed')
  })
  it('requires the exact issued first workout, and rejects all-out substitutions and earlier sessions', () => {
    const p = initialAssessmentPrescription(randomUUID(), '2090-01-01', constraintsFixture)
    const first = {
      workoutId: p.workoutId,
      scheduledDate: p.scheduledDate,
      definition: p.definition,
      cancelled: false,
    }
    expect(() => validateInitialAssessment(p, [first])).not.toThrow()
    expect(() =>
      validateInitialAssessment(p, [{ ...first, definition: definitionFixture }]),
    ).toThrow(/issued easy/)
    expect(() =>
      validateInitialAssessment(p, [
        { ...first, workoutId: randomUUID(), scheduledDate: '2089-12-31' },
        first,
      ]),
    ).toThrow(/first workout/)
  })
  it('rejects longer sessions, increased weekly load and exact intensity after one observation', () => {
    const original = {
      workoutId: randomUUID(),
      scheduledDate: '2090-01-05',
      definition: structuredClone(definitionFixture),
      cancelled: false,
    }
    const window = { startDate: '2090-01-01', endDate: '2090-01-28' }
    const longer = {
      ...original,
      definition: {
        ...definitionFixture,
        steps: [
          {
            type: 'step' as const,
            termination: { type: 'time' as const, durationSeconds: 2400 },
            target: { type: 'free' as const },
          },
        ],
      },
    }
    expect(() => assertConservativeCalibration([original], [longer], window, true)).toThrow(
      /longest/,
    )
    expect(() =>
      assertConservativeCalibration(
        [original],
        [original, { ...original, workoutId: randomUUID(), scheduledDate: '2090-01-06' }],
        window,
        true,
      ),
    ).toThrow(/weekly/)
    const intensity = {
      ...original,
      definition: {
        ...definitionFixture,
        steps: [
          {
            type: 'step' as const,
            termination: { type: 'time' as const, durationSeconds: 1800 },
            target: { type: 'pace' as const, minSecondsPerKm: 250, maxSecondsPerKm: 270 },
          },
        ],
      },
    }
    expect(() => assertConservativeCalibration([original], [intensity], window, true)).toThrow(
      /exact pace/,
    )
    expect(() => assertConservativeCalibration([original], [longer], window, false)).not.toThrow()
    expect(() => assertConservativeCalibration([original], [original], window, true)).not.toThrow()
  })
})

it('uses partial assessment evidence without a second assessment or blanket run-walk prompt', () => {
  expect(
    prePlanAssessmentContextSchema.parse({
      policyVersion: 'initial-assessment-v2',
      assessmentRecorded: true,
      confidence: 'low',
      continuousRunning: 'yes',
      observation: {
        activityId: randomUUID(),
        startedAt: '2026-12-06T23:55:00Z',
        durationSeconds: 360,
        durationBasis: 'timer',
        elapsedDurationSeconds: 420,
        movingDurationSeconds: 350,
        distanceMeters: 900,
        paceSecondsPerKm: 400,
        averageHrBpm: null,
        maxHrBpm: null,
        reliability: 'paired_observation',
      },
      feedback: { effort: 'comfortable', discomfort: false, stoppedEarly: true },
      guidance: ['Short observations are useful.'],
    }).observation,
  ).toMatchObject({ durationSeconds: 360, distanceMeters: 900 })
  expect(PLAN_EXCHANGE_INSTRUCTIONS).toContain('Do not prescribe another Initial Assessment')
  expect(PLAN_EXCHANGE_INSTRUCTIONS).toContain(
    'Missing Garmin history does not imply novice status',
  )
  expect(PLAN_EXCHANGE_INSTRUCTIONS).toContain(
    'do not prescribe repeated one-minute run-walk intervals',
  )
})

describe('RUN-98 observed metrics, never estimated history', () => {
  const fixture = () => ({
    id: randomUUID(),
    startedAt: new Date('2026-12-06T23:55:00Z'),
    totalMs: BigInt(1800000),
    elapsedMs: BigInt(2100000),
    movingMs: BigInt(1700000),
    distanceMeters: new Prisma.Decimal(4000),
    avgSpeedMps: null,
    avgHrBpm: null,
    maxHrBpm: null,
    laps: [],
  })
  it('uses timer duration and paired pace, allowing missing HR and midnight boundaries', () => {
    const result = observedAssessment(randomUUID(), definitionFixture, fixture())
    expect(observedAssessmentSchema.safeParse(result).success).toBe(true)
    expect(result).toMatchObject({
      reliable: true,
      durationSeconds: 1800,
      durationBasis: 'timer',
      paceSecondsPerKm: 450,
      paceBasis: 'timer_distance',
      averageHrBpm: null,
      startedAt: '2026-12-06T23:55:00.000Z',
    })
    expect(result.quality).toContain('missing_heart_rate')
  })
  it('labels elapsed fallback and recorded speed instead of inventing paired metrics', () => {
    const activity = fixture()
    expect(
      observedAssessment(randomUUID(), definitionFixture, { ...activity, totalMs: null }),
    ).toMatchObject({ durationSeconds: 2100, durationBasis: 'elapsed', paceSecondsPerKm: 525 })
    expect(
      observedAssessment(randomUUID(), definitionFixture, {
        ...activity,
        totalMs: null,
        elapsedMs: null,
        distanceMeters: null,
        avgSpeedMps: new Prisma.Decimal(2),
      }),
    ).toMatchObject({
      reliable: false,
      durationSeconds: null,
      distanceMeters: null,
      paceSecondsPerKm: 500,
      paceBasis: 'recorded_speed',
    })
  })
  it('does not treat short, abandoned or contradictory records as reliable completion', () => {
    const activity = fixture()
    expect(
      observedAssessment(randomUUID(), definitionFixture, {
        ...activity,
        totalMs: BigInt(60000),
        distanceMeters: new Prisma.Decimal(100),
      }),
    ).toMatchObject({
      reliable: false,
      quality: expect.arrayContaining(['shorter_than_prescribed']),
    })
    expect(
      observedAssessment(randomUUID(), definitionFixture, {
        ...activity,
        elapsedMs: BigInt(900000),
      }),
    ).toMatchObject({
      reliable: false,
      paceSecondsPerKm: null,
      quality: expect.arrayContaining(['inconsistent_metrics']),
    })
    expect(
      observedAssessment(randomUUID(), definitionFixture, {
        ...activity,
        totalMs: null,
        elapsedMs: null,
        distanceMeters: null,
      }),
    ).toMatchObject({
      reliable: false,
      durationSeconds: null,
      distanceMeters: null,
      paceSecondsPerKm: null,
    })
  })
})
