import { describe, expect, it, vi } from 'vitest'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import { exchangeRequestSchema } from '@/schemas/plan-exchange.v1'
import { getOwnerContext } from '@/server/authorization/ownership'
import {
  INTERVALS_MAX_RENDERED_STEPS,
  mapWorkoutToIntervals,
} from '@/server/intervals/workout-mapping'
import { createPlanExchangePackage } from './package'
import { exportArtifact } from './export'
import { initialFixture, initialV2Fixture, refreshFixture, refreshV2Fixture } from './fixtures'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))

const owner = getOwnerContext({ id: 'athlete', role: 'USER', email: null })
const schedule = { localDate: '2026-11-16', timeZone: 'Asia/Tokyo' }
const externalId = 'running-coach:test'
const example: WorkoutDefinition = {
  schemaVersion: 1,
  name: 'Easy continuous run - 14 min',
  sport: 'RUNNING',
  steps: [
    {
      type: 'step',
      name: 'Warm up',
      termination: { type: 'time', durationSeconds: 120 },
      target: { type: 'free' },
    },
    {
      type: 'repeat',
      count: 3,
      steps: [
        {
          type: 'step',
          name: 'Easy run',
          termination: { type: 'distance', distanceMeters: 400 },
          target: { type: 'pace', minSecondsPerKm: 360, maxSecondsPerKm: 390 },
        },
        {
          type: 'step',
          name: 'Recovery',
          termination: { type: 'time', durationSeconds: 60 },
          target: { type: 'free' },
        },
      ],
    },
    {
      type: 'step',
      name: 'Cool down',
      termination: { type: 'time', durationSeconds: 120 },
      target: { type: 'free' },
    },
  ],
}

describe('planning instructions for Intervals.icu publication', () => {
  it.each(['initial-v1', 'refresh-v1', 'initial-v2', 'refresh-v2', 'initial-v3', 'refresh-v3'])(
    'includes the adapter rules in the %s request',
    (mode) => {
      const isRefresh = mode.startsWith('refresh')
      const request = mode.endsWith('v1')
        ? isRefresh
          ? refreshFixture(owner)
          : initialFixture(owner)
        : isRefresh
          ? refreshV2Fixture(owner)
          : initialV2Fixture(owner)
      const adapted = mode.endsWith('v3')
        ? exchangeRequestSchema.parse({
            ...request,
            schemaVersion: 3,
            goal: null,
            purpose: 'RUNNING_FITNESS',
          })
        : request
      const prompt = createPlanExchangePackage(adapted).instructions
      expect(prompt).toContain('Give every generated workout step a short, non-empty name')
      expect(prompt).toContain('including every step inside a repeat group')
      expect(prompt).toContain('{"type":"step","name":"Easy run","termination":')
      expect(prompt).toContain('Keep a supplied initialAssessment definition exactly as provided')
      expect(prompt).toContain('English letters and spaces only')
      expect(prompt).toContain(
        'lap, ramp, free, freeride, pace, hr, lthr, power, intensity or repeat',
      )
      expect(prompt).toContain(`at most ${INTERVALS_MAX_RENDERED_STEPS} rendered lines per workout`)
      expect(prompt).toContain('whole seconds, meters and seconds per kilometer')
      expect(prompt).toContain('allowedCreateWorkoutIds only for creates')
      if (mode.endsWith('v3')) {
        expect(prompt).toContain('Versions 2 and 3 use relative readiness stages')
        expect(prompt).toContain('For versions 2 and 3, propose a revised adaptive strategy')
      }
    },
  )

  it('uses the current instructions when generating an artifact from a previously issued snapshot', () => {
    const snapshot = initialV2Fixture(owner)
    const artifact = exportArtifact(snapshot)
    expect(artifact.prompt).toContain('Give every generated workout step a short, non-empty name')
    expect(artifact.prompt).toContain('saved as training-plan.json and uploaded')
    expect(artifact.prompt).not.toContain('paste/import path')
    expect(JSON.parse(artifact.json).request).toEqual(snapshot)
    expect(artifact.prompt).toContain(artifact.json)
  })

  it('maps the safe examples, including repeat steps and a workout title containing digits', () => {
    const mapped = mapWorkoutToIntervals({ workout: example, schedule, externalId })
    expect(mapped.event.name).toBe('Easy continuous run - 14 min')
    expect(mapped.event.description).toContain('- Warm up 120s')
    expect(mapped.event.description).toContain('- Easy run 400mtr')
    expect(mapped.event.description).toContain('- Recovery 60s')
    expect(mapped.event.description).toContain('- Cool down 120s')
    const unnamed: WorkoutDefinition = {
      ...example,
      steps: [
        {
          type: 'step',
          termination: { type: 'time', durationSeconds: 840 },
          target: { type: 'free' },
        },
      ],
    }
    expect(
      mapWorkoutToIntervals({ workout: unnamed, schedule, externalId }).event.description,
    ).toBe('- 840s')
  })

  it.each(['Easy 14 min', 'Easy-run', 'Press lap', 'pace'])(
    'rejects unsafe cue %s instead of silently changing it',
    (name) => {
      const invalid: WorkoutDefinition = {
        ...example,
        steps: [
          {
            type: 'step',
            name,
            termination: { type: 'time', durationSeconds: 840 },
            target: { type: 'free' },
          },
        ],
      }
      expect(() => mapWorkoutToIntervals({ workout: invalid, schedule, externalId })).toThrow(
        'Workout cannot be mapped',
      )
    },
  )
})
