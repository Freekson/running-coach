import { z } from 'zod'
import {
  exchangeRequestSchema,
  exchangeRequestV2Schema,
  exchangeResponseSchema,
  exchangeResponseV2Schema,
} from './plan-exchange.v1'

const semanticPolicy =
  'Zod is authoritative. Also enforce calendar validity, timezone/units, coverage/null semantics, consent, unique IDs, matching request/mode/draft and revision versions, phase continuity, allowed future dates/identities and schedule constraints. Recheck live ownership, versions and locks before approval; schema validity does not approve or publish.'
export const planExchangeRequestJsonSchema = {
  ...z.toJSONSchema(exchangeRequestSchema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeRequest v1',
  $comment: semanticPolicy,
}
export const planExchangeResponseV2JsonSchema = {
  ...z.toJSONSchema(exchangeResponseV2Schema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeResponse v2',
  $comment: semanticPolicy,
}
export const planExchangeRequestV2JsonSchema = {
  ...z.toJSONSchema(exchangeRequestV2Schema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeRequest v2',
  $comment: semanticPolicy,
}
export const planExchangeResponseJsonSchema = {
  ...z.toJSONSchema(exchangeResponseSchema, { target: 'draft-2020-12', reused: 'ref' }),
  title: 'PlanExchangeResponse v1',
  $comment: semanticPolicy,
}
