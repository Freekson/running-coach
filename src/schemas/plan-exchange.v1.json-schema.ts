import { z } from 'zod'
import {
  exchangeRequestLegacySchema,
  exchangeFitnessRequestV3Schema,
  exchangeRequestV2Schema,
  exchangeResponseLegacySchema,
  exchangeResponseV2Schema,
  exchangeResponseV3Schema,
} from './plan-exchange.v1'

const semanticPolicy =
  'Zod is authoritative. Also enforce calendar validity, timezone/units, coverage/null semantics, consent, unique IDs, matching request/mode/draft and revision versions, phase continuity, allowed future dates/identities and schedule constraints. Recheck live ownership, versions and locks before approval; schema validity does not approve or publish.'
// Existing responses may contain legacy warnings, but new exports should not request them.
const responseOutputSchema = z.discriminatedUnion('mode', [
  exchangeResponseLegacySchema.options[0].omit({ warnings: true }),
  exchangeResponseLegacySchema.options[1].omit({ warnings: true }),
])
const responseV2OutputSchema = z.discriminatedUnion('mode', [
  exchangeResponseV2Schema.options[0].omit({ warnings: true }),
  exchangeResponseV2Schema.options[1].omit({ warnings: true }),
])
const responseV3OutputSchema = z.discriminatedUnion('mode', [
  exchangeResponseV3Schema.options[0].omit({ warnings: true }),
  exchangeResponseV3Schema.options[1].omit({ warnings: true }),
])
export const planExchangeRequestJsonSchema = {
  ...z.toJSONSchema(exchangeRequestLegacySchema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeRequest v1',
  $comment: semanticPolicy,
}
export const planExchangeResponseV2JsonSchema = {
  ...z.toJSONSchema(responseV2OutputSchema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeResponse v2',
  $comment: semanticPolicy,
}
export const planExchangeRequestV2JsonSchema = {
  ...z.toJSONSchema(exchangeRequestV2Schema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeRequest v2',
  $comment: semanticPolicy,
}
export const planExchangeResponseJsonSchema = {
  ...z.toJSONSchema(responseOutputSchema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeResponse v1',
  $comment: semanticPolicy,
}
export const planExchangeFitnessRequestV3JsonSchema = {
  ...z.toJSONSchema(exchangeFitnessRequestV3Schema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeRequest v3 — running fitness',
  $comment: semanticPolicy,
}
export const planExchangeResponseV3JsonSchema = {
  ...z.toJSONSchema(responseV3OutputSchema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeResponse v3',
  $comment: semanticPolicy,
}
