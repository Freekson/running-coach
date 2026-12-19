import 'server-only'
import { Prisma } from '@prisma/client'
import { goalInputSchema } from '@/lib/goals'
import { reconcileOwnerPlanCompletions } from './automatic-completion'

import { ownedWhere, ownerId, type OwnerContext } from '@/server/authorization/ownership'
import { getPrismaClient } from '@/server/db/client'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { constraintsFromDraft } from './content'
import type { PlansOverview } from '@/lib/plans-overview'
import { healthLocalDay } from '@/lib/health-history'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { activityReadScope } from '@/server/activity/visibility'
import { activityDayBoundary } from '@/server/activity/history'
import { readPrePlanObservation } from './assessment/preplan-observation'

export async function getPlansOverview(owner: OwnerContext): Promise<PlansOverview> {
  const where = ownedWhere(owner, {})
  await reconcileOwnerPlanCompletions(owner)
  const prisma = await getPrismaClient()
  return prisma.$transaction(
    async (tx) => {
      const [plans, drafts, assessments] = await Promise.all([
        tx.trainingPlan.findMany({
          where,
          include: {
            goal: { select: { name: true, archived: true, type: true } },
            currentRevision: {
              include: {
                workouts: { include: { workout: true }, orderBy: { scheduledDate: 'asc' } },
              },
            },
          },
          orderBy: [
            { endedAt: { sort: 'desc', nulls: 'last' } },
            { updatedAt: 'desc' },
            { id: 'asc' },
          ],
        }),
        tx.planDraft.findMany({
          where: ownedWhere(owner, { state: { not: 'APPROVED' } }),
          include: {
            goal: { select: { name: true, archived: true, type: true } },
            plan: { select: { currentRevisionId: true, status: true } },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        }),
        tx.goalAssessment.findMany({
          where: ownedWhere(owner, {
            status: { in: ['PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN'] },
            goal: { archived: false },
            plan: { is: null },
          }),
          include: { goal: { select: { name: true, type: true } } },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        }),
      ])
      const receipts = await tx.workoutPublication.findMany({
        where: ownedWhere(owner, {
          provider: 'INTERVALS' as const,
          localWorkoutId: {
            in: plans.flatMap(
              (plan) => plan.currentRevision?.workouts.map((row) => row.workoutId) ?? [],
            ),
          },
        }),
        select: { localWorkoutId: true, approvedRevisionId: true, status: true },
      })
      const byWorkout = new Map(receipts.map((row) => [row.localWorkoutId, row]))
      const seen = new Set<string>()
      const draftEntries = drafts.map((draft) => {
        const key = `${draft.goalId}:${draft.planId ?? 'initial'}:${draft.baseRevisionId ?? ''}`
        const resumable =
          !draft.goal.archived &&
          !seen.has(key) &&
          (draft.planId
            ? draft.plan?.status === 'ACTIVE' &&
              draft.baseRevisionId === draft.plan.currentRevisionId
            : !draft.baseRevisionId)
        seen.add(key)
        return {
          id: draft.id,
          goalId: draft.goalId,
          goalName: draft.goal.name,
          goalType: goalInputSchema.shape.type.safeParse(draft.goal.type).data,
          planId: draft.planId,
          state: draft.state,
          version: draft.version,
          resumable,
          recoveryJson: JSON.stringify(
            {
              id: draft.id,
              goalId: draft.goalId,
              planId: draft.planId,
              baseRevisionId: draft.baseRevisionId,
              state: draft.state,
              version: draft.version,
              constraints: constraintsFromDraft(draft),
              content: draft.content,
            },
            null,
            2,
          ),
        }
      })
      const scope = assessments.some((assessment) =>
        ['PENDING', 'RECORDED'].includes(assessment.status),
      )
        ? await activityReadScope(owner, tx)
        : undefined
      const now = new Date()
      const assessmentEntries: PlansOverview['assessments'] = await Promise.all(
        assessments.map(async (assessment) => {
          const scheduledDate = assessment.scheduledDate.toISOString().slice(0, 10)
          const datePassed = scheduledDate < healthLocalDay(now.toISOString(), assessment.timezone)
          const observation = ['READY_TO_PLAN', 'RECORDED'].includes(assessment.status)
            ? await readPrePlanObservation(tx, owner, assessment.activityId)
            : null
          const availableActivity =
            ['PENDING', 'RECORDED'].includes(assessment.status) && scope
              ? await tx.activity.findFirst({
                  where: {
                    AND: [
                      scope,
                      {
                        sourceProvider: 'GARMIN',
                        sportType: 'RUNNING',
                        startedAt: {
                          gte: activityDayBoundary(scheduledDate, assessment.timezone),
                          lte: now,
                        },
                        plannedWorkout: null,
                        OR: [
                          { goalAssessment: null },
                          { goalAssessment: { is: { userId: ownerId(owner), id: assessment.id } } },
                        ],
                      },
                    ],
                  },
                  select: { id: true },
                })
              : null
          return {
            goalId: assessment.goalId,
            goalName: assessment.goal.name,
            goalType: goalInputSchema.shape.type.safeParse(assessment.goal.type).data,
            scheduledDate,
            datePassed,
            stage:
              assessment.status === 'READY_TO_PLAN' && observation
                ? 'ready'
                : assessment.status === 'RECORDED' && (observation || availableActivity)
                  ? 'record'
                  : assessment.status !== 'PENDING'
                    ? 'needs_attention'
                    : availableActivity
                      ? 'record'
                      : 'scheduled',
            draftId:
              draftEntries.find(
                (draft) => draft.goalId === assessment.goalId && !draft.planId && draft.resumable,
              )?.id ?? null,
          }
        }),
      )
      return {
        assessments: assessmentEntries,
        plans: plans.map((plan) => {
          const snapshot = planSnapshotSchema.safeParse(plan.currentRevision?.snapshot)
          const next = plan.currentRevision?.workouts?.find(
            (row) =>
              !row.cancelled &&
              !row.workout.completedAt &&
              !snapshot.data?.skippedWorkoutIds?.includes(row.workoutId) &&
              row.scheduledDate.toISOString().slice(0, 10) >=
                healthLocalDay(new Date().toISOString(), row.timezone),
          )
          const publishable = plan.currentRevision?.workouts.filter((row) => !row.cancelled) ?? []
          const sent = publishable.filter((row) => {
            const receipt = byWorkout.get(row.workoutId)
            return (
              receipt?.status === 'PUBLISHED' &&
              receipt.approvedRevisionId === plan.currentRevisionId
            )
          }).length
          const attention = publishable.some((row) => {
            const receipt = byWorkout.get(row.workoutId)
            return receipt && ['FAILED', 'UNCERTAIN', 'SUPERSEDED'].includes(receipt.status)
          })
          return {
            publication: attention
              ? 'attention'
              : sent && sent === publishable.length
                ? 'sent'
                : receipts.some((receipt) =>
                      publishable.some((row) => row.workoutId === receipt.localWorkoutId),
                    )
                  ? 'partial'
                  : 'unsent',
            id: plan.id,
            goalId: plan.goalId,
            goalName: plan.goal.name,
            goalType: goalInputSchema.shape.type.safeParse(plan.goal.type).data,
            archived: plan.goal.archived,
            status: plan.status,
            endedAt: plan.endedAt?.toISOString() ?? null,
            revisionId: plan.currentRevisionId,
            cleanup: !plan.remoteCleanupRequested
              ? 'kept'
              : plan.remoteCleanupFinishedAt
                ? 'finished'
                : 'pending',
            nextSession: next
              ? {
                  name: workoutDefinitionSchema.parse(next.definition).name,
                  date: next.scheduledDate.toISOString().slice(0, 10),
                }
              : null,
            revisionNumber: plan.currentRevision?.revisionNumber ?? null,
            detailWindow: snapshot.success ? snapshot.data.detailWindow : null,
          }
        }),
        drafts: draftEntries,
      }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  )
}
