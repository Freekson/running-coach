import { expect, it, vi } from 'vitest'
import { getOwnerContext } from '@/server/authorization/ownership'
import { exchangeRequestSchema, responseSchemaForRequest } from '@/schemas/plan-exchange.v1'
import { createPlanExchangePackage, parsePlanResponseJson } from './package'
import {
  fixtureId,
  initialFixture,
  initialResponseFixture,
  initialV2Fixture,
  initialV2ResponseFixture,
  refreshFixture,
  refreshResponseFixture,
  refreshV2Fixture,
  refreshV2ResponseFixture,
} from './fixtures'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))

it('validates a version 3 fitness request without a goal and requires a matching response', () => {
  const owner = getOwnerContext({ id: fixtureId(900), role: 'USER', email: null })
  const base = initialV2Fixture(owner)
  const request = {
    ...base,
    schemaVersion: 3,
    goal: null,
    purpose: 'RUNNING_FITNESS',
    draft: { ...base.draft, constraints: { ...base.draft.constraints, eventDate: null } },
  }
  expect(exchangeRequestSchema.safeParse(request).success).toBe(true)
  expect(exchangeRequestSchema.safeParse({ ...request, purpose: 'GOAL' }).success).toBe(false)
  expect(exchangeRequestSchema.safeParse({ ...request, goal: base.goal }).success).toBe(false)
  const response = { ...initialV2ResponseFixture(), schemaVersion: 3 }
  expect(responseSchemaForRequest(request).safeParse(response).success).toBe(true)
  expect(
    responseSchemaForRequest(request).safeParse({ ...response, schemaVersion: 2 }).success,
  ).toBe(false)
  expect(createPlanExchangePackage(request).instructions).toContain('without a target goal')
})

it('omits notes from new response schemas but accepts legacy notes in saved responses', () => {
  const owner = getOwnerContext({ id: fixtureId(900), role: 'USER', email: null })
  const v2Initial = initialV2Fixture(owner)
  const v2Refresh = refreshV2Fixture(owner)
  const fitnessRequest = (request: typeof v2Initial | typeof v2Refresh) => ({
    ...request,
    schemaVersion: 3,
    goal: null,
    purpose: 'RUNNING_FITNESS',
    draft: { ...request.draft, constraints: { ...request.draft.constraints, eventDate: null } },
  })
  const cases = [
    [initialFixture(owner), initialResponseFixture()],
    [refreshFixture(owner), refreshResponseFixture()],
    [v2Initial, initialV2ResponseFixture()],
    [v2Refresh, refreshV2ResponseFixture()],
    [fitnessRequest(v2Initial), { ...initialV2ResponseFixture(), schemaVersion: 3 }],
    [fitnessRequest(v2Refresh), { ...refreshV2ResponseFixture(), schemaVersion: 3 }],
  ] as const
  for (const [request, response] of cases) {
    const exported = createPlanExchangePackage(request)
    expect(JSON.stringify(exported.expectedResponseSchema)).not.toContain('"warnings"')
    expect(exported.instructions).toContain('Do not include a warnings field')
    const legacy = { ...response, warnings: ['Old imported note'] }
    expect(parsePlanResponseJson(JSON.stringify(legacy), request)).toEqual(legacy)
    expect(parsePlanResponseJson(JSON.stringify(response), request)).toEqual(response)
  }
})
