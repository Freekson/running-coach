import 'server-only'

import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { ownedWhere, type OwnerContext } from '@/server/authorization/ownership'
import { getPrismaClient } from '@/server/db/client'
import { calendarToday } from '@/lib/training-calendar'
import type { DashboardNextWorkout } from '@/lib/dashboard'
import { reconcileOwnerPlanCompletions } from './automatic-completion'
import { workoutCompletionAt } from './completion'
import { refreshablePlanStatus } from './transaction'

export async function getDashboardSchedule(
  owner: OwnerContext,
  timezone: string,
  now = new Date(),
): Promise<{ nextWorkout: DashboardNextWorkout | null; pausedPlanId: string | null }> {
  await reconcileOwnerPlanCompletions(owner)
  const prisma = await getPrismaClient()
  const today = calendarToday(timezone, now)
  const plans = await prisma.trainingPlan.findMany({
    where: ownedWhere(owner, { status: refreshablePlanStatus, currentRevisionId: { not: null } }),
    select: {
      id: true,
      name: true,
      status: true,
      currentRevision: {
        select: {
          workouts: {
            where: {
              scheduledDate: { gte: new Date(`${today}T00:00:00.000Z`) },
              cancelled: false,
              workout: { removedByPause: false },
            },
            select: {
              workoutId: true,
              scheduledDate: true,
              timezone: true,
              definition: true,
              workout: {
                select: {
                  completedAt: true,
                  completedActivityId: true,
                  completionAt: true,
                  completionFromActivity: true,
                },
              },
            },
            orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
          },
        },
      },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
  })

  const paused = plans.find((plan) => plan.status === 'PAUSED')
  if (paused) return { nextWorkout: null, pausedPlanId: paused.id }
  const nextWorkout =
    plans
      .flatMap((plan) =>
        (plan.currentRevision?.workouts ?? []).flatMap((workout) => {
          if (workoutCompletionAt(workout.workout)) return []
          const definition = workoutDefinitionSchema.safeParse(workout.definition)
          if (!definition.success) return []
          return [
            {
              id: workout.workoutId,
              planId: plan.id,
              planName: plan.name?.trim() || 'Training plan',
              name: definition.data.name,
              sport: definition.data.sport,
              date: workout.scheduledDate.toISOString().slice(0, 10),
              timezone: workout.timezone,
              definition: definition.data,
            },
          ]
        }),
      )
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))[0] ?? null
  return { nextWorkout, pausedPlanId: null }
}
