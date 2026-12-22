import 'server-only'

import { renamePlanSchema } from '@/lib/plan-name'
import { getPrismaClient } from '@/server/db/client'
import {
  ownedIdWhere,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'

/** The name belongs to the plan itself, not to an approved revision. */
export async function renameTrainingPlan(owner: OwnerContext, input: unknown) {
  const command = renamePlanSchema.parse(input)
  const where = ownedIdWhere(owner, command.planId)
  const prisma = await getPrismaClient()
  const result = await prisma.trainingPlan.updateMany({ where, data: { name: command.name } })
  if (result.count !== 1) throw new OwnedResourceNotFoundError()
}
