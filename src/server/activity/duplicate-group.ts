import 'server-only'
import type { Prisma } from '@prisma/client'
import { ownedWhere, type OwnerContext } from '@/server/authorization/ownership'

/** Follow the entire flagged group, including indirect cross-provider duplicates. */
export async function activityDuplicateGroup(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  id: string,
) {
  const ids = new Set([id])
  let frontier = [id]
  while (frontier.length) {
    const edges = await tx.activityDuplicateCandidate.findMany({
      where: ownedWhere(owner, {
        OR: [{ firstActivityId: { in: frontier } }, { secondActivityId: { in: frontier } }],
      }),
      select: { firstActivityId: true, secondActivityId: true },
    })
    frontier = []
    for (const edge of edges) {
      for (const next of [edge.firstActivityId, edge.secondActivityId]) {
        if (!ids.has(next)) {
          ids.add(next)
          frontier.push(next)
        }
      }
    }
  }
  return [...ids]
}
