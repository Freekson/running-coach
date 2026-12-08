import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
import { getOwnerContext } from '@/server/authorization/ownership'
import { goalInputSchema } from '@/lib/goals'
import { exchangeRequestSchema, responseSchemaForRequest } from '@/schemas/plan-exchange.v1'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import {
  initialFixture,
  initialV2Fixture,
  initialV2ResponseFixture,
  refreshV2Fixture,
  refreshV2ResponseFixture,
  adaptiveMacroFixture,
  validRequestFixtures,
  fixtureId,
} from './fixtures'
import { createPlanExchangePackage, parsePlanRequestJson } from './package'
import { buildImportProposal } from './proposal'
import { planCompletionReached } from '../automatic-completion'

const owner = getOwnerContext({ id: fixtureId(900), role: 'USER', email: null })
describe('RUN-100 adaptive contract and legacy boundaries', () => {
  it.each([null, '2026-11-16'])(
    'preserves the approved real start on refresh when draft start is %s',
    (startDate) => {
      const request = refreshV2Fixture(owner)
      if (request.mode !== 'refresh') throw new Error('Refresh required')
      request.draft.constraints.startDate = startDate
      request.currentApprovedRevision.macroPlan = adaptiveMacroFixture('2026-11-16')
      expect(createPlanExchangePackage(request).instructions).toContain(
        'Refresh must preserve currentApprovedRevision.macroPlan.startDate',
      )
      const response = { ...refreshV2ResponseFixture(), operations: [] }
      expect(responseSchemaForRequest(request).safeParse(response).success).toBe(true)
      response.macroPlan.startDate = '2026-01-01'
      expect(responseSchemaForRequest(request).safeParse(response).success).toBe(false)
      expect(() =>
        buildImportProposal(
          [],
          response,
          request.draft.constraints,
          new Date(request.generatedAt),
          request.currentApprovedRevision.macroPlan,
        ),
      ).toThrow('preserve the approved Plan start')
    },
  )
  it.each(['COMPLETION', 'PERFORMANCE', 'VOLUME', 'CONSISTENCY'] as const)(
    'exports a deadline-free %s objective',
    (type) => {
      const request = initialV2Fixture(owner)
      request.goal = goalInputSchema.parse({
        ...request.goal,
        type,
        targetTimeSeconds: type === 'PERFORMANCE' ? 1800 : null,
        distanceMeters: type === 'CONSISTENCY' ? null : 5000,
        targetCount: type === 'CONSISTENCY' ? 3 : null,
        measurementWindow: type === 'CONSISTENCY' || type === 'VOLUME' ? 'WEEK' : null,
        durationWeeks: type === 'CONSISTENCY' ? 8 : null,
      })
      const packet = createPlanExchangePackage(request)
      expect(packet.request.goal).not.toHaveProperty('targetDate')
      expect(packet.request.draft.constraints.eventDate).toBeUndefined()
      expect(packet.expectedResponseSchema.title).toBe('PlanExchangeResponse v2')
      expect(packet.instructions).toContain('Never invent an event date')
      expect(responseSchemaForRequest(request).safeParse(initialV2ResponseFixture()).success).toBe(
        true,
      )
    },
  )

  it('accepts unavailable horizons and keeps strict canonical workouts and correlation', () => {
    const request = initialV2Fixture(owner),
      response = initialV2ResponseFixture()
    expect(responseSchemaForRequest(request).parse(response)).toEqual(response)
    expect(response.macroPlan).not.toHaveProperty('endDate')
    for (const patch of [
      { requestId: fixtureId(999) },
      { schemaVersion: 1 },
      { draftVersion: 99 },
      {
        workouts: [
          {
            ...response.workouts[0],
            definition: { ...response.workouts[0].definition, steps: [] },
          },
        ],
      },
    ])
      expect(responseSchemaForRequest(request).safeParse({ ...response, ...patch }).success).toBe(
        false,
      )
    expect(
      responseSchemaForRequest(request).safeParse({
        ...response,
        macroPlan: { ...response.macroPlan, endDate: '2027-01-31' },
      }).success,
    ).toBe(false)
  })

  it('rejects hallucinated event fields and certainty unsupported by the shared evidence', () => {
    const request = initialV2Fixture(owner),
      response = initialV2ResponseFixture()
    for (const patch of [
      { eventDate: '2027-01-31' },
      { confidence: 'high' },
      { estimatedHorizon: { minWeeks: 8, maxWeeks: 12 } },
      { confidence: 'low', estimatedHorizon: { minWeeks: 8, maxWeeks: 12 } },
    ])
      expect(
        responseSchemaForRequest(request).safeParse({
          ...response,
          macroPlan: { ...response.macroPlan, ...patch },
        }).success,
      ).toBe(false)
    request.draft.constraints.eventDate = '2026-11-25'
    expect(exchangeRequestSchema.safeParse(request).success).toBe(false)
  })

  it('updates projections on the same Plan without reusing privacy placeholders or rewriting its base', () => {
    const request = refreshV2Fixture(owner),
      response = refreshV2ResponseFixture()
    if (request.mode !== 'refresh') throw new Error('Expected refresh')
    request.trainingContext = {
      ...validRequestFixtures(owner)['regular-full-history'].trainingContext,
      lifecycle: request.trainingContext.lifecycle,
    }
    const before = structuredClone(request.currentApprovedRevision)
    response.macroPlan = {
      ...adaptiveMacroFixture(),
      confidence: 'low',
      estimatedHorizon: { minWeeks: 12, maxWeeks: 18 },
    }
    expect(responseSchemaForRequest(request).safeParse(response).success).toBe(true)
    const result = buildImportProposal(
      [],
      { ...response, operations: [] },
      request.draft.constraints,
      new Date(request.generatedAt),
      request.currentApprovedRevision.macroPlan,
    )
    expect(result.content.schemaVersion).toBe(2)
    expect(result.content.macroPlan).toEqual(response.macroPlan)
    expect(request.currentApprovedRevision).toEqual(before)
  })

  it('reads old dated JSON as version 1 without converting its Goal date to an event', () => {
    const legacy = initialFixture(owner)
    const result = parsePlanRequestJson(JSON.stringify(legacy))
    expect(result.schemaVersion).toBe(1)
    expect(result.goal).toHaveProperty('targetDate', '2027-01-31')
    expect(result.draft.constraints.eventDate).toBeUndefined()
    expect(exchangeRequestSchema.safeParse({ ...legacy, schemaVersion: 2 }).success).toBe(false)
  })

  it.each([
    ['2027-03-13T12:00:00Z', '2027-03-13', '2027-03-14', '2027-03-27'],
    ['2027-11-06T12:00:00Z', '2027-11-06', '2027-11-07', '2027-11-20'],
  ])(
    'preserves 14 local workout dates across DST at %s',
    (generatedAt, athleteLocalDate, startDate, endDate) => {
      const request = initialV2Fixture(owner),
        response = initialV2ResponseFixture()
      request.generatedAt = generatedAt
      request.athleteLocalDate = athleteLocalDate
      request.timezone = request.draft.constraints.timezone = 'America/New_York'
      request.trainingContext.activityHistoryCoverage.timezone =
        request.trainingContext.recentTrainingSummary.timezone = request.timezone
      request.draft.constraints.startDate = startDate
      request.allowedDetailWindow = { startDate, endDate }
      response.detailWindow = request.allowedDetailWindow
      response.macroPlan.startDate = startDate
      response.workouts[0].scheduledDate = startDate
      expect(responseSchemaForRequest(request).safeParse(response).success).toBe(true)
    },
  )

  it('does not automatically complete an open-ended Plan after its detailed block', () => {
    const request = initialV2Fixture(owner),
      response = initialV2ResponseFixture()
    const snapshot = planSnapshotSchema.parse({
      schemaVersion: 2,
      macroPlan: response.macroPlan,
      detailWindow: response.detailWindow,
      constraints: request.draft.constraints,
      goal: request.goal,
    })
    expect(
      planCompletionReached(
        { ...goalInputSchema.parse(snapshot.goal), id: 'synthetic', archived: false },
        false,
        snapshot.macroPlan.startDate,
        snapshot.constraints.timezone,
        new Date('2090-01-01T00:00:00Z'),
      ),
    ).toBe(false)
  })
})
