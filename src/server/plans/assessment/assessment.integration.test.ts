import { adaptiveMacroFixture } from '../exchange/fixtures'
import { createHash, randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import { Prisma, type PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPrismaClient } from '@/server/db/client'
import { getOwnerContext, type OwnerContext } from '@/server/authorization/ownership'
import { defaultExportConsent as exportConsentDefaults } from '@/lib/plan-export'
import { exchangeRequestSchema, type ExchangeRequest } from '@/schemas/plan-exchange.v1'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { createPlanDraft } from '../drafts'
import { appendApprovedRevision } from '../snapshots'
import {
  approvePlanDraft,
  createPlanRefreshDraft,
  saveGeneratedPlan,
  validateGeneratedPlan,
} from '../revisions'
import { constraintsFixture, contentFixture, definitionFixture } from '../fixtures'
import { issuePlanExport, validatePlanExportArtifact } from '../exchange/export'
import { approvePlanImport } from '../exchange/approve'
import { previewPlanImport } from '../exchange/import'
import { linkActivity, unlinkActivity } from '@/server/activity/matching'
import { exportAccount } from '@/server/account/export'
import { endTrainingPlan } from '../lifecycle'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { initialAssessmentPrescription } from './policy'
import {
  getPrePlanAssessment,
  listPrePlanAssessmentStates,
  recordPrePlanAssessmentActivity,
  reschedulePrePlanAssessment,
  startPrePlanAssessment,
  updatePrePlanAssessmentSettings,
} from './preplan'
import { assertRequiredAssessment } from './skipped-publication'
import { deleteAllImportedGarminData } from '@/server/provider/vault'
import { getTrainingCalendar } from '../calendar'
import { archiveGoal } from '@/server/goals/goals'
import {
  getPlanAssessment,
  calibrationMustStayConservative,
  keepCurrentPlan,
  planCalibrationForExport,
  saveWorkoutFeedback,
} from './service'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))

const feedbackExportConsent = { ...exportConsentDefaults, assessmentFeedback: true }

const requested = process.env.npm_lifecycle_event === 'test:db'
if (requested) config()
const enabled =
  requested &&
  ['test', 'development'].includes(process.env.APP_DATABASE_ENV ?? '') &&
  !!process.env.DATABASE_URL &&
  !!process.env.DIRECT_URL &&
  !process.env.VERCEL_ENV
if (requested && !enabled) throw new Error('Isolated development/test database required')

describe.skipIf(!enabled)(
  'RUN-98 PostgreSQL assessment, private feedback and versioned refinement',
  () => {
    let prisma: PrismaClient, owner: OwnerContext, other: OwnerContext, goalId: string
    const prefix = `run98-${randomUUID()}`
    beforeAll(async () => {
      prisma = await getPrismaClient()
    })
    beforeEach(async () => {
      const a = await prisma.user.create({ data: { authSubject: `${prefix}-${randomUUID()}` } })
      const b = await prisma.user.create({
        data: { authSubject: `${prefix}-${randomUUID()}`, role: 'ADMIN' },
      })
      owner = getOwnerContext({ id: a.id, role: 'USER', email: null })
      other = getOwnerContext({ id: b.id, role: 'ADMIN', email: null })
      goalId = (
        await prisma.goal.create({
          data: {
            userId: a.id,
            name: 'Synthetic assessment goal',
            type: 'COMPLETION',
            distanceMeters: 5000,
            surface: 'ANY',
            targetDate: new Date('2090-03-31'),
          },
        })
      ).id
      const connection = await prisma.integrationConnection.create({
        data: {
          userId: a.id,
          provider: 'GARMIN',
          authMethod: 'API_KEY',
          status: 'REVOKED',
          externalAccountId: `${prefix}-${a.id}`,
        },
      })
      const today = healthLocalDay(new Date().toISOString(), 'UTC')
      await prisma.syncCursor.create({
        data: {
          userId: a.id,
          connectionId: connection.id,
          dataType: 'GARMIN_IMPORT_ACTIVITIES',
          lastSyncedAt: new Date(),
          cursorOrCheckpoint: {
            version: 2,
            startDate: addHealthDays(today, -84),
            endDate: addHealthDays(today, -1),
            nextDate: null,
            timezone: 'UTC',
          },
        },
      })
      await prisma.activity.createMany({
        data: [2, 5, 9, 12].map((offset) => ({
          userId: a.id,
          sourceProvider: 'GARMIN' as const,
          garminAccountId: `${prefix}-${a.id}`,
          sportType: 'RUNNING',
          startedAt: new Date(`${addHealthDays(today, -offset)}T12:00:00Z`),
          listStartedAt: new Date(`${addHealthDays(today, -offset)}T12:00:00Z`),
          totalMs: BigInt(1800000),
          elapsedMs: BigInt(1900000),
          distanceMeters: 4000,
        })),
      })
    })
    afterAll(async () => {
      if (prisma) {
        await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
        await prisma.$disconnect()
      }
    })

    async function ready(draftId: string, content: ReturnType<typeof contentFixture>) {
      const generated = await saveGeneratedPlan(owner, { draftId, expectedVersion: 0 }, content)
      return validateGeneratedPlan(owner, { draftId, expectedVersion: generated.version })
    }
    async function scenario(selection: 'included' | 'skipped' | 'preplan' | 'none' = 'included') {
      const prescription = initialAssessmentPrescription(
        randomUUID(),
        '2090-01-01',
        constraintsFixture,
      )
      const content = contentFixture()
      content.workouts = [0, 1, 2, 3].map((index) => ({
        workoutId: index ? randomUUID() : prescription.workoutId,
        scheduledDate: index
          ? `2090-01-${String(1 + index * 4).padStart(2, '0')}`
          : prescription.scheduledDate,
        cancelled: false,
        definition: index ? structuredClone(definitionFixture) : prescription.definition,
      }))
      const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const validated = await ready(draft.id, content)
      if (selection === 'preplan') {
        const initial = await activity()
        await prisma.goalAssessment.create({
          data: {
            userId: owner.userId,
            goalId,
            policyVersion: 'initial-assessment-v2',
            status: 'READY_TO_PLAN',
            scheduledDate: initial.startedAt,
            timezone: 'UTC',
            definition: prescription.definition,
            activityId: initial.id,
            effort: 'hard',
            discomfort: true,
            stoppedEarly: true,
          },
        })
      }
      const revision = await approvePlanDraft(
        owner,
        {
          draftId: draft.id,
          expectedVersion: validated.version,
          expectedRevisionId: null,
          approve: true,
        },
        undefined,
        selection === 'preplan' || selection === 'none'
          ? undefined
          : {
              initialAssessment: {
                policyVersion: 'initial-assessment-v1',
                selection,
                ...(selection === 'included' ? { workoutId: prescription.workoutId } : {}),
              },
            },
      )
      return { revision, content }
    }
    async function activity(index = 0, userId = owner.userId) {
      return prisma.activity.create({
        data: {
          userId,
          sourceProvider: 'GARMIN',
          garminAccountId: `${prefix}-${userId}`,
          sportType: 'RUNNING',
          startedAt: new Date(Date.now() - (4 - index) * 86400000),
          listStartedAt: new Date(Date.now() - (4 - index) * 86400000),
          totalMs: BigInt(1800000),
          elapsedMs: BigInt(1900000),
          distanceMeters: 4000,
        },
      })
    }
    async function match(s: Awaited<ReturnType<typeof scenario>>, index = 0) {
      const a = await activity(index)
      await linkActivity(owner, {
        activityId: a.id,
        expectedWorkoutId: null,
        planId: s.revision.planId,
        expectedRevisionId: s.revision.id,
        workoutId: s.content.workouts[index].workoutId,
      })
      return a
    }
    function saveCommand(s: Awaited<ReturnType<typeof scenario>>, activityId: string, index = 0) {
      return {
        planId: s.revision.planId,
        expectedRevisionId: s.revision.id,
        workoutId: s.content.workouts[index].workoutId,
        activityId,
        feedback: { effort: 'hard', discomfort: true, stoppedEarly: true },
      }
    }
    async function calibration(planId: string, consent = feedbackExportConsent) {
      return prisma.$transaction((tx) =>
        planCalibrationForExport(tx, owner, planId, consent, new Date()),
      )
    }
    it('uses the completed pre-plan assessment and later workout feedback for calibration', async () => {
      const s = await scenario('preplan')
      const followUp = await match(s, 1)
      await saveWorkoutFeedback(owner, saveCommand(s, followUp.id, 1))
      const view = await getPlanAssessment(owner, s.revision.planId)
      expect(view?.feedback).toMatchObject({ effort: 'hard', discomfort: true, stoppedEarly: true })
      expect(view?.followUps).toContainEqual(
        expect.objectContaining({
          feedback: expect.objectContaining({
            effort: 'hard',
            discomfort: true,
            stoppedEarly: true,
          }),
        }),
      )
      expect(view?.refinement.caution).toBe(true)
      expect(view?.result).not.toBeNull()
      const initialFeedback = {
        planId: s.revision.planId,
        expectedRevisionId: s.revision.id,
        workoutId: view!.result!.workoutId,
        activityId: view!.result!.activityId,
        feedback: { effort: 'comfortable', discomfort: false, stoppedEarly: false },
      }
      await expect(saveWorkoutFeedback(other, initialFeedback)).rejects.toThrow()
      await saveWorkoutFeedback(owner, initialFeedback)
      expect((await getPlanAssessment(owner, s.revision.planId))?.feedback).toEqual(
        initialFeedback.feedback,
      )
      const context = await calibration(s.revision.planId)
      expect(context?.feedback).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ activityId: followUp.id, effort: 'hard' }),
        ]),
      )
      await expect(getPlanAssessment(other, s.revision.planId)).rejects.toThrow()
    }, 30000)
    it('keeps feedback on the current workout after relinking and does not resurrect removed feedback', async () => {
      const s = await scenario()
      const run = await match(s, 0)
      const firstWorkout = s.content.workouts[0].workoutId
      const secondWorkout = s.content.workouts[1].workoutId
      const hard = { effort: 'hard', discomfort: true, stoppedEarly: true } as const
      const easy = { effort: 'easy', discomfort: false, stoppedEarly: false } as const
      await saveWorkoutFeedback(owner, { ...saveCommand(s, run.id), feedback: hard })
      const consent = { ...feedbackExportConsent, recordedActivityMetrics: false }
      const before = await calibration(s.revision.planId, consent)
      const draft = await createPlanRefreshDraft(owner, {
        planId: s.revision.planId,
        baseRevisionId: s.revision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent,
      })
      const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      const response = {
        schemaVersion: 2,
        mode: 'refresh',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        baseRevisionId: s.revision.id,
        baseRevisionNumber: s.revision.revisionNumber,
        macroPlan: adaptiveMacroFixture(s.content.macroPlan.startDate),
        detailWindow: s.content.detailWindow,
        operations: [],
      }
      expect(
        (await previewPlanImport(owner, command(request), JSON.stringify(response))).valid,
      ).toBe(true)
      const move = (from: string | null, to: string) => ({
        activityId: run.id,
        expectedWorkoutId: from,
        planId: s.revision.planId,
        expectedRevisionId: s.revision.id,
        workoutId: to,
      })
      await expect(linkActivity(other, move(firstWorkout, secondWorkout))).rejects.toThrow()
      await linkActivity(owner, move(firstWorkout, secondWorkout))
      const moved = await calibration(s.revision.planId, consent)
      expect(moved?.feedback).toEqual([
        expect.objectContaining({ workoutId: secondWorkout, activityId: run.id, ...hard }),
      ])
      expect(moved?.evidenceKey).not.toBe(before?.evidenceKey)
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
      expect((await getPlanAssessment(owner, s.revision.planId))?.followUps).toContainEqual(
        expect.objectContaining({
          result: expect.objectContaining({ workoutId: secondWorkout }),
          feedback: hard,
        }),
      )
      expect(
        await prisma.workoutFeedback.count({
          where: { userId: owner.userId, planId: s.revision.planId },
        }),
      ).toBe(1)
      await saveWorkoutFeedback(owner, { ...saveCommand(s, run.id, 1), feedback: easy })
      await linkActivity(owner, move(secondWorkout, firstWorkout))
      expect((await calibration(s.revision.planId, consent))?.feedback).toEqual([
        expect.objectContaining({ workoutId: firstWorkout, ...hard }),
      ])
      await unlinkActivity(owner, { activityId: run.id, expectedWorkoutId: firstWorkout })
      await linkActivity(owner, move(null, secondWorkout))
      expect((await calibration(s.revision.planId, consent))?.feedback).toEqual([
        expect.objectContaining({ workoutId: secondWorkout, ...easy }),
      ])
      await saveWorkoutFeedback(owner, { ...saveCommand(s, run.id, 1), feedback: null })
      expect(
        await prisma.workoutFeedback.findMany({
          where: { userId: owner.userId, planId: s.revision.planId },
        }),
      ).toEqual([
        expect.objectContaining({
          workoutId: secondWorkout,
          activityId: run.id,
          effort: null,
          discomfort: null,
          stoppedEarly: null,
        }),
      ])
      await linkActivity(owner, move(secondWorkout, firstWorkout))
      expect((await calibration(s.revision.planId, consent))?.feedback).toBeUndefined()
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: s.revision.planId } }))
          .currentRevisionId,
      ).toBe(s.revision.id)
    }, 30000)

    it('keeps feedback with an activity moved between plans without reviving feedback cleared in the new plan', async () => {
      const first = await scenario()
      const run = await match(first, 0)
      const hard = { effort: 'hard', discomfort: true, stoppedEarly: true } as const
      await saveWorkoutFeedback(owner, { ...saveCommand(first, run.id), feedback: hard })
      await prisma.workoutFeedback.updateMany({
        where: { userId: owner.userId, planId: first.revision.planId, activityId: run.id },
        data: { updatedAt: new Date('2025-01-01T00:00:00Z') },
      })
      const originalGoal = goalId
      goalId = (
        await prisma.goal.create({
          data: {
            userId: owner.userId,
            name: 'Second synthetic goal',
            type: 'COMPLETION',
            distanceMeters: 5000,
            surface: 'ANY',
          },
        })
      ).id
      const second = await scenario()
      goalId = originalGoal
      const move = (from: string, index: number) => ({
        activityId: run.id,
        expectedWorkoutId: from,
        planId: second.revision.planId,
        expectedRevisionId: second.revision.id,
        workoutId: second.content.workouts[index].workoutId,
      })
      await expect(
        linkActivity(other, move(first.content.workouts[0].workoutId, 1)),
      ).rejects.toThrow()
      await linkActivity(owner, move(first.content.workouts[0].workoutId, 1))
      const consent = { ...feedbackExportConsent, recordedActivityMetrics: false }
      expect((await calibration(second.revision.planId, consent))?.feedback).toEqual([
        expect.objectContaining({
          workoutId: second.content.workouts[1].workoutId,
          activityId: run.id,
          ...hard,
        }),
      ])
      expect((await getPlanAssessment(owner, second.revision.planId))?.followUps).toContainEqual(
        expect.objectContaining({
          result: expect.objectContaining({ workoutId: second.content.workouts[1].workoutId }),
          feedback: hard,
        }),
      )
      await saveWorkoutFeedback(owner, { ...saveCommand(second, run.id, 1), feedback: null })
      expect((await calibration(second.revision.planId, consent))?.feedback).toBeUndefined()
      expect(
        await prisma.workoutFeedback.findFirst({
          where: { userId: owner.userId, planId: first.revision.planId, activityId: run.id },
        }),
      ).toMatchObject(hard)
      // A previously saved row in another plan must not override this plan's explicit clear.
      await prisma.workoutFeedback.updateMany({
        where: { userId: owner.userId, planId: first.revision.planId, activityId: run.id },
        data: { updatedAt: new Date('2099-01-01T00:00:00Z') },
      })
      await linkActivity(owner, move(second.content.workouts[1].workoutId, 2))
      expect((await calibration(second.revision.planId, consent))?.feedback).toBeUndefined()
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: first.revision.planId } }))
          .currentRevisionId,
      ).toBe(first.revision.id)
    }, 30000)

    it.each(['saved', 'cleared', 'rematched'] as const)(
      'preserves %s activity feedback when recording an assessment',
      async (state) => {
        const first = await scenario()
        const run = await match(first, 0)
        const original = { effort: 'hard', discomfort: true, stoppedEarly: true } as const
        await saveWorkoutFeedback(owner, { ...saveCommand(first, run.id), feedback: original })
        if (state === 'cleared')
          await saveWorkoutFeedback(owner, { ...saveCommand(first, run.id), feedback: null })
        if (state === 'rematched') {
          const firstWorkout = first.content.workouts[0].workoutId
          const secondWorkout = first.content.workouts[1].workoutId
          const move = (from: string, to: string) => ({
            activityId: run.id,
            expectedWorkoutId: from,
            planId: first.revision.planId,
            expectedRevisionId: first.revision.id,
            workoutId: to,
          })
          await linkActivity(owner, move(firstWorkout, secondWorkout))
          await saveWorkoutFeedback(owner, {
            ...saveCommand(first, run.id, 1),
            feedback: { effort: 'easy', discomfort: false, stoppedEarly: false },
          })
          // The current pair is authoritative even if another record is newer.
          await prisma.workoutFeedback.updateMany({
            where: { userId: owner.userId, workoutId: secondWorkout, activityId: run.id },
            data: { updatedAt: new Date('2099-01-01T00:00:00Z') },
          })
          await linkActivity(owner, move(secondWorkout, firstWorkout))
          expect((await getPlanAssessment(owner, first.revision.planId))?.feedback).toEqual(
            original,
          )
        }
        await unlinkActivity(owner, {
          activityId: run.id,
          expectedWorkoutId: first.content.workouts[0].workoutId,
        })
        await prisma.activity.deleteMany({ where: { userId: owner.userId, id: { not: run.id } } })
        await prisma.syncCursor.deleteMany({ where: { userId: owner.userId } })
        goalId = (
          await prisma.goal.create({
            data: {
              userId: owner.userId,
              name: 'New synthetic assessment goal',
              type: 'COMPLETION',
              distanceMeters: 5000,
              surface: 'ANY',
            },
          })
        ).id
        const assessment = await startPrePlanAssessment(owner, { goalId, browserTimezone: 'UTC' })
        await prisma.activity.update({
          where: { id: run.id },
          data: { startedAt: new Date(), listStartedAt: new Date() },
        })
        await expect(
          recordPrePlanAssessmentActivity(other, assessment.id, run.id),
        ).rejects.toThrow()
        const recorded = await recordPrePlanAssessmentActivity(
          owner,
          assessment.id,
          run.id,
          {},
          new Date(Date.now() + 1000),
        )
        const expected =
          state === 'cleared' ? { effort: null, discomfort: null, stoppedEarly: null } : original
        expect(recorded).toMatchObject(expected)
        const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
        const request = await issue(draft.id, draft.version)
        expect(request.trainingContext.prePlanAssessment?.feedback).toEqual(expected)
      },
      30000,
    )

    it('keeps the recorded assessment in the calendar after the plan is approved', async () => {
      const saved = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
        include: { activity: true },
      })
      if (!assessment.activity) throw new Error('Assessment activity required')
      const date = healthLocalDay(assessment.activity.startedAt.toISOString(), assessment.timezone)
      const calendar = await getTrainingCalendar(owner, { date, view: 'week' })
      const day = calendar.days.find((entry) => entry.date === date)
      expect(day?.workouts).toContainEqual(
        expect.objectContaining({
          id: assessment.id,
          source: 'GOAL_ASSESSMENT',
          status: 'completed',
          assessmentPlanningActive: false,
          activity: expect.objectContaining({ id: assessment.activity.id }),
        }),
      )
      expect(day?.activities.some((entry) => entry.id === assessment.activityId)).toBe(false)
      const scheduledDate = addHealthDays(date, -14)
      await prisma.goalAssessment.update({
        where: { id: assessment.id },
        data: { scheduledDate: new Date(`${scheduledDate}T00:00:00Z`) },
      })
      const originalWeek = await getTrainingCalendar(owner, { date: scheduledDate, view: 'week' })
      expect(
        originalWeek.days.flatMap((entry) => entry.workouts).some((w) => w.id === assessment.id),
      ).toBe(false)
      const actualWeek = await getTrainingCalendar(owner, { date, view: 'week' })
      expect(actualWeek.days.flatMap((entry) => entry.workouts)).toContainEqual(
        expect.objectContaining({ id: assessment.id, date, status: 'completed' }),
      )
      const foreign = await getTrainingCalendar(other, { date, view: 'week' })
      expect(
        foreign.days.flatMap((entry) => entry.workouts).some((w) => w.id === assessment.id),
      ).toBe(false)
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: saved.revision.planId } }))
          .currentRevisionId,
      ).toBe(saved.revision.id)
      await expect(archiveGoal(other, goalId, true)).rejects.toThrow()
      await archiveGoal(owner, goalId, true)
      const archived = await getTrainingCalendar(owner, { date, view: 'week' })
      expect(archived.days.flatMap((entry) => entry.workouts)).toContainEqual(
        expect.objectContaining({
          id: assessment.id,
          status: 'completed',
          goalArchived: true,
          activity: expect.objectContaining({ id: assessment.activityId }),
        }),
      )
      expect(
        archived.days
          .flatMap((entry) => entry.activities)
          .some((a) => a.id === assessment.activityId),
      ).toBe(false)
      const pendingGoal = await prisma.goal.create({
        data: {
          userId: owner.userId,
          name: 'Archived pending assessment',
          type: 'COMPLETION',
          distanceMeters: 5000,
          surface: 'ANY',
          archived: true,
        },
      })
      const pending = await prisma.goalAssessment.create({
        data: {
          userId: owner.userId,
          goalId: pendingGoal.id,
          policyVersion: 'initial-assessment-v2',
          status: 'PENDING',
          scheduledDate: new Date(`${date}T00:00:00Z`),
          timezone: assessment.timezone,
          definition: definitionFixture,
        },
      })
      const pendingCalendar = await getTrainingCalendar(owner, { date, view: 'week' })
      expect(
        pendingCalendar.days.flatMap((entry) => entry.workouts).some((w) => w.id === pending.id),
      ).toBe(false)
      const unreviewedRun = await activity()
      await prisma.goalAssessment.update({
        where: { id: pending.id },
        data: { status: 'RECORDED', activityId: unreviewedRun.id },
      })
      const unreviewedCalendar = await getTrainingCalendar(owner, { date, view: 'week' })
      expect(
        unreviewedCalendar.days.flatMap((entry) => entry.workouts).some((w) => w.id === pending.id),
      ).toBe(false)
      const archivedForeign = await getTrainingCalendar(other, { date, view: 'week' })
      expect(
        archivedForeign.days.flatMap((entry) => entry.workouts).some((w) => w.id === assessment.id),
      ).toBe(false)
      await deleteAllImportedGarminData(owner)
      const withoutActivity = await getTrainingCalendar(owner, {
        date: scheduledDate,
        view: 'week',
      })
      expect(withoutActivity.days.flatMap((entry) => entry.workouts)).toContainEqual(
        expect.objectContaining({ id: assessment.id, status: 'completed', activity: null }),
      )
    }, 30000)

    it('excludes a replaced Garmin account from assessment feedback in initial and refresh requests', async () => {
      const saved = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const visibleArtifact = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      const visible = exchangeRequestSchema.parse(JSON.parse(visibleArtifact.json).request)
      if (!visibleArtifact.sourceRevision) throw new Error('Source revision required')
      const check = {
        requestId: visibleArtifact.requestId,
        sourceRevision: visibleArtifact.sourceRevision,
      }
      expect(visibleArtifact.json).not.toContain(visibleArtifact.sourceRevision)
      expect(visibleArtifact.json).not.toContain(`${prefix}-${owner.userId}`)
      expect(await validatePlanExportArtifact(owner, check)).toEqual(visibleArtifact)
      expect(await validatePlanExportArtifact(other, check)).toBeNull()
      expect(
        await validatePlanExportArtifact(owner, check, new Date('2090-01-01T00:00:00Z')),
      ).toBeNull()
      expect(
        await validatePlanExportArtifact(owner, { ...check, sourceRevision: 'f'.repeat(64) }),
      ).toBeNull()
      expect(visible.trainingContext.prePlanAssessment?.feedback).toEqual({
        effort: 'hard',
        discomfort: true,
        stoppedEarly: true,
      })
      if (!assessment.activityId) throw new Error('Assessment activity required')
      const assessmentFeedback = {
        planId: saved.revision.planId,
        expectedRevisionId: saved.revision.id,
        workoutId: assessment.id,
        activityId: assessment.activityId,
      }
      await saveWorkoutFeedback(owner, { ...assessmentFeedback, feedback: null })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      await saveWorkoutFeedback(owner, {
        ...assessmentFeedback,
        feedback: { effort: 'hard', discomfort: true, stoppedEarly: true },
      })
      expect(await validatePlanExportArtifact(owner, check)).toEqual(visibleArtifact)
      await prisma.integrationConnection.update({
        where: { userId_provider: { userId: owner.userId, provider: 'GARMIN' } },
        data: { externalAccountId: `${prefix}-replacement` },
      })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      const refreshResponse = {
        schemaVersion: 2,
        mode: 'refresh',
        requestId: visible.requestId,
        draftVersion: visible.draft.version,
        baseRevisionId: saved.revision.id,
        baseRevisionNumber: saved.revision.revisionNumber,
        macroPlan: adaptiveMacroFixture(saved.content.macroPlan.startDate),
        detailWindow: saved.content.detailWindow,
        operations: [],
      }
      expect(
        await previewPlanImport(owner, command(visible), JSON.stringify(refreshResponse)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
      const hidden = await issue(refresh.id, refresh.version)
      expect(hidden.trainingContext.prePlanAssessment?.feedback).toBeUndefined()
      expect(hidden.trainingContext.prePlanAssessment?.observation).toBeUndefined()
      const withoutMetrics = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: { ...feedbackExportConsent, recordedActivityMetrics: false },
      })
      expect(
        exchangeRequestSchema.parse(JSON.parse(withoutMetrics.json).request).trainingContext
          .prePlanAssessment?.feedback,
      ).toBeUndefined()
      await prisma.activity.createMany({
        data: [2, 5, 9, 12].map((offset) => ({
          userId: owner.userId,
          sourceProvider: 'GARMIN' as const,
          garminAccountId: `${prefix}-replacement`,
          sportType: 'RUNNING',
          startedAt: new Date(Date.now() - offset * 86400000),
          listStartedAt: new Date(Date.now() - offset * 86400000),
          totalMs: BigInt(1800000),
          elapsedMs: BigInt(1900000),
          distanceMeters: 4000,
        })),
      })
      const initial = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const initialArtifact = await issuePlanExport(owner, {
        draftId: initial.id,
        expectedVersion: initial.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      const initialRequest = exchangeRequestSchema.parse(JSON.parse(initialArtifact.json).request)
      if (!initialArtifact.sourceRevision) throw new Error('Source revision required')
      const initialCheck = {
        requestId: initialArtifact.requestId,
        sourceRevision: initialArtifact.sourceRevision,
      }
      expect(
        await validatePlanExportArtifact(owner, initialCheck, new Date('2090-01-01T12:00:00Z')),
      ).toBeNull()
      expect(
        await validatePlanExportArtifact(owner, initialCheck, new Date('2090-01-02T00:00:00Z')),
      ).toBeNull()
      expect(initialRequest.trainingContext.prePlanAssessment?.feedback).toBeUndefined()
      const content = contentFixture()
      const response = {
        schemaVersion: 2,
        mode: 'initial',
        requestId: initialRequest.requestId,
        draftVersion: initialRequest.draft.version,
        macroPlan: adaptiveMacroFixture(content.macroPlan.startDate),
        detailWindow: content.detailWindow,
        workouts: content.workouts.map((workout) => ({
          workoutId: randomUUID(),
          scheduledDate: workout.scheduledDate,
          definition: workout.definition,
        })),
      }
      expect(
        (await previewPlanImport(owner, command(initialRequest), JSON.stringify(response))).valid,
      ).toBe(true)
      await prisma.integrationConnection.update({
        where: { userId_provider: { userId: owner.userId, provider: 'GARMIN' } },
        data: { externalAccountId: `${prefix}-${owner.userId}` },
      })
      expect(
        await previewPlanImport(owner, command(initialRequest), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
      if (!assessment.activityId) throw new Error('Assessment activity required')
      await prisma.activity.update({
        where: { id: assessment.activityId },
        data: { elapsedMs: BigInt(1000) },
      })
      const inconsistent = await issue(refresh.id, refresh.version)
      expect(inconsistent.trainingContext.prePlanAssessment?.observation).toBeUndefined()
      expect(inconsistent.trainingContext.prePlanAssessment?.feedback).toEqual({
        effort: 'hard',
        discomfort: true,
        stoppedEarly: true,
      })
      await expect(
        issuePlanExport(other, {
          draftId: refresh.id,
          expectedVersion: refresh.version,
          allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
          consent: feedbackExportConsent,
        }),
      ).rejects.toThrow()
      const beforeDeletion = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      if (!beforeDeletion.sourceRevision) throw new Error('Source revision required')
      const deletedCheck = {
        requestId: beforeDeletion.requestId,
        sourceRevision: beforeDeletion.sourceRevision,
      }
      expect(await validatePlanExportArtifact(owner, deletedCheck)).toEqual(beforeDeletion)
      await deleteAllImportedGarminData(owner)
      expect(await validatePlanExportArtifact(owner, deletedCheck)).toBeNull()
      for (const version of ['plan-export-source-v1', 'plan-export-source-v2']) {
        const forged = createHash('sha256')
          .update(JSON.stringify([version, owner.userId, beforeDeletion.requestId, null]))
          .digest('hex')
        expect(
          await validatePlanExportArtifact(owner, { ...deletedCheck, sourceRevision: forged }),
        ).toBeNull()
      }
    }, 30000)

    it('invalidates a cached refresh when follow-up feedback changes or is cleared', async () => {
      const saved = await scenario('preplan')
      const run = await match(saved, 1)
      await saveWorkoutFeedback(owner, saveCommand(saved, run.id, 1))
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect(await validatePlanExportArtifact(owner, check)).toEqual(artifact)
      await saveWorkoutFeedback(owner, {
        ...saveCommand(saved, run.id, 1),
        feedback: { effort: 'easy', discomfort: false, stoppedEarly: false },
      })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      await saveWorkoutFeedback(owner, { ...saveCommand(saved, run.id, 1), feedback: null })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: saved.revision.planId } }))
          .currentRevisionId,
      ).toBe(saved.revision.id)
    }, 30000)

    it('requires a new assessment when the result for an earlier plan is no longer current', async () => {
      const saved = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      if (!assessment.activityId) throw new Error('Assessment activity required')
      const previousDay = new Date(Date.now() - 30 * 86400000)
      await prisma.activity.update({
        where: { id: assessment.activityId },
        data: { startedAt: previousDay, listStartedAt: previousDay },
      })
      await prisma.activity.deleteMany({
        where: { userId: owner.userId, id: { not: assessment.activityId } },
      })
      await prisma.syncCursor.deleteMany({ where: { userId: owner.userId } })
      await expect(
        prisma.$transaction((tx) =>
          assertRequiredAssessment(tx, owner, goalId, 'optional_easy_session'),
        ),
      ).rejects.toThrow(/assessment/i)
      expect(await listPrePlanAssessmentStates(owner)).toContainEqual({
        goalId,
        recorded: false,
        pending: false,
      })
      const next = await startPrePlanAssessment(owner, { goalId, createNewPlan: true })
      expect(next.id).not.toBe(assessment.id)
      expect(next.status).toBe('PENDING')
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: saved.revision.planId } }))
          .currentRevisionId,
      ).toBe(saved.revision.id)
      expect(
        (await prisma.goalAssessment.findUniqueOrThrow({ where: { id: assessment.id } }))
          .activityId,
      ).toBe(assessment.activityId)
    }, 30000)

    it('keeps an old recorded assessment in calendar history when a new one is started', async () => {
      await prisma.activity.deleteMany({ where: { userId: owner.userId } })
      await prisma.syncCursor.deleteMany({ where: { userId: owner.userId } })
      const run = await activity()
      const oldDay = addHealthDays(healthLocalDay(new Date().toISOString(), 'UTC'), -30)
      await prisma.activity.update({
        where: { id: run.id },
        data: {
          startedAt: new Date(`${oldDay}T12:00:00Z`),
          listStartedAt: new Date(`${oldDay}T12:00:00Z`),
        },
      })
      const old = await prisma.goalAssessment.create({
        data: {
          userId: owner.userId,
          goalId,
          policyVersion: 'initial-assessment-v2',
          status: 'READY_TO_PLAN',
          scheduledDate: new Date(`${oldDay}T00:00:00Z`),
          timezone: 'UTC',
          definition: initialAssessmentPrescription(randomUUID(), oldDay, constraintsFixture)
            .definition,
          activityId: run.id,
        },
      })
      expect(await listPrePlanAssessmentStates(owner)).toContainEqual({
        goalId,
        recorded: false,
        pending: false,
      })
      const next = await startPrePlanAssessment(owner, { goalId })
      expect(next.id).not.toBe(old.id)
      expect(
        (await prisma.goalAssessment.findUniqueOrThrow({ where: { id: old.id } })).activityId,
      ).toBe(run.id)
      const calendar = await getTrainingCalendar(owner, { date: oldDay, view: 'week' })
      expect(calendar.days.flatMap((day) => day.workouts)).toContainEqual(
        expect.objectContaining({
          id: old.id,
          status: 'completed',
          activity: expect.objectContaining({ id: run.id }),
        }),
      )
      await archiveGoal(owner, goalId, true)
      const archivedCalendar = await getTrainingCalendar(owner, { date: oldDay, view: 'week' })
      expect(archivedCalendar.days.flatMap((day) => day.workouts)).toContainEqual(
        expect.objectContaining({ id: old.id, status: 'completed', goalArchived: true }),
      )
      const otherRun = await activity(0, other.userId)
      await deleteAllImportedGarminData(owner)
      expect(
        await prisma.goalAssessment.findUniqueOrThrow({ where: { id: old.id } }),
      ).toMatchObject({
        status: 'CANCELED',
        activityId: null,
      })
      expect(
        await prisma.goalAssessment.findUniqueOrThrow({ where: { id: next.id } }),
      ).toMatchObject({
        status: 'PENDING',
      })
      expect(await prisma.activity.findUnique({ where: { id: otherRun.id } })).not.toBeNull()
    }, 30000)

    it('reissues cached evidence after a new unlinked run is synced', async () => {
      const saved = await scenario('preplan')
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const selection = {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      }
      const artifact = await issuePlanExport(owner, selection)
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect((await validatePlanExportArtifact(owner, check))?.requestId).toBe(artifact.requestId)
      await activity(2)
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      const fresh = await issuePlanExport(owner, selection)
      expect(fresh.requestId).not.toBe(artifact.requestId)
      if (!fresh.sourceRevision) throw new Error('Source revision required')
      expect(
        (
          await validatePlanExportArtifact(owner, {
            requestId: fresh.requestId,
            sourceRevision: fresh.sourceRevision,
          })
        )?.requestId,
      ).toBe(fresh.requestId)
    }, 30000)

    it('invalidates cached profile context without exposing it to another owner', async () => {
      const saved = await scenario('preplan')
      await prisma.athleteProfile.upsert({
        where: { userId: owner.userId },
        create: { userId: owner.userId, experienceLevel: 'ADVANCED', measurementSystem: 'METRIC' },
        update: { experienceLevel: 'ADVANCED', measurementSystem: 'METRIC' },
      })
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const selection = {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      }
      const artifact = await issuePlanExport(owner, selection)
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect((await validatePlanExportArtifact(owner, check))?.requestId).toBe(artifact.requestId)
      await prisma.athleteProfile.update({
        where: { userId: owner.userId },
        data: { displayName: 'Updated name' },
      })
      expect((await validatePlanExportArtifact(owner, check))?.requestId).toBe(artifact.requestId)
      await prisma.athleteProfile.update({
        where: { userId: owner.userId },
        data: { experienceLevel: 'BEGINNER', measurementSystem: 'IMPERIAL' },
      })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      expect(await validatePlanExportArtifact(other, check)).toBeNull()
      const fresh = await issuePlanExport(owner, selection)
      const request = exchangeRequestSchema.parse(JSON.parse(fresh.json).request)
      expect(request.measurementSystem).toBe('IMPERIAL')
      expect(fresh.json).not.toContain('Saved training experience level: advanced')
    }, 30000)

    it('invalidates cached optional recovery after newer recovery data is imported', async () => {
      const saved = await scenario('preplan')
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: { ...feedbackExportConsent, recovery: true },
      })
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect((await validatePlanExportArtifact(owner, check))?.requestId).toBe(artifact.requestId)
      const day = addHealthDays(healthLocalDay(new Date().toISOString(), 'UTC'), -1)
      await prisma.dailyHealthMetric.create({
        data: {
          userId: owner.userId,
          sourceProvider: 'GARMIN',
          garminAccountId: `${prefix}-${owner.userId}`,
          localDate: new Date(`${day}T00:00:00Z`),
          sourceTimezone: 'UTC',
          restingHrBpm: 55,
          summaryFetchedAt: new Date(),
        },
      })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
    }, 30000)

    it('shows a short recorded pre-plan assessment as completed with caution', async () => {
      const saved = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      if (!assessment.activityId) throw new Error('Assessment activity required')
      await prisma.activity.update({
        where: { id: assessment.activityId },
        data: { totalMs: BigInt(360000), elapsedMs: BigInt(360000), distanceMeters: 700 },
      })
      await prisma.goalAssessment.update({
        where: { id: assessment.id },
        data: { stoppedEarly: true },
      })
      expect(await getPlanAssessment(owner, saved.revision.planId)).toMatchObject({
        status: 'completed',
        result: { reliable: true },
        refinement: { caution: true },
      })
    }, 30000)

    it('updates a pending assessment session with owner and revision checks', async () => {
      await prisma.activity.deleteMany({ where: { userId: owner.userId } })
      await prisma.syncCursor.deleteMany({ where: { userId: owner.userId } })
      const assessment = await startPrePlanAssessment(owner, { goalId })
      const input = {
        goalId,
        assessmentId: assessment.id,
        expectedUpdatedAt: assessment.updatedAt.toISOString(),
        continuousRunning: 'no',
        maxSessionMinutes: 10,
      }
      await expect(updatePrePlanAssessmentSettings(other, input)).rejects.toThrow()
      const updated = await updatePrePlanAssessmentSettings(owner, input)
      expect(updated.continuousRunning).toBe('no')
      expect(updated.definition).not.toEqual(assessment.definition)
      await expect(updatePrePlanAssessmentSettings(owner, input)).rejects.toThrow()
      expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
    }, 30000)

    it('keeps a missed assessment definition when the next session is adjusted', async () => {
      await prisma.activity.deleteMany({ where: { userId: owner.userId } })
      await prisma.syncCursor.deleteMany({ where: { userId: owner.userId } })
      const assessment = await startPrePlanAssessment(owner, { goalId })
      const today = healthLocalDay(new Date().toISOString(), assessment.timezone)
      const yesterday = addHealthDays(today, -1)
      const missed = await prisma.goalAssessment.update({
        where: { id: assessment.id },
        data: { scheduledDate: new Date(`${yesterday}T00:00:00Z`) },
      })
      const input = {
        goalId,
        assessmentId: missed.id,
        expectedUpdatedAt: missed.updatedAt.toISOString(),
        continuousRunning: 'no',
        maxSessionMinutes: 10,
      }
      await expect(updatePrePlanAssessmentSettings(owner, input)).rejects.toThrow()
      const rescheduled = await reschedulePrePlanAssessment(owner, missed.id, today)
      const updated = await updatePrePlanAssessmentSettings(owner, {
        ...input,
        assessmentId: rescheduled.id,
        expectedUpdatedAt: rescheduled.updatedAt.toISOString(),
      })
      expect(updated.definition).not.toEqual(missed.definition)
      const calendar = await getTrainingCalendar(owner, { date: yesterday, view: 'week' })
      expect(calendar.days.flatMap((day) => day.workouts)).toContainEqual(
        expect.objectContaining({
          id: missed.id,
          date: yesterday,
          definition: missed.definition,
          status: 'missed',
        }),
      )
    }, 30000)

    it('invalidates a cached refresh when a matched activity is enriched', async () => {
      const saved = await scenario('preplan')
      const run = await match(saved, 1)
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect((await validatePlanExportArtifact(owner, check))?.requestId).toBe(artifact.requestId)
      await prisma.activity.update({ where: { id: run.id }, data: { distanceMeters: 4100 } })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      expect(await validatePlanExportArtifact(other, check)).toBeNull()
    }, 30000)

    it('invalidates a cached request after its goal changes', async () => {
      const saved = await scenario('preplan')
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect((await validatePlanExportArtifact(owner, check))?.requestId).toBe(artifact.requestId)
      await prisma.goal.update({ where: { id: goalId }, data: { name: 'Changed goal' } })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
    }, 30000)

    it('invalidates a cached refresh when a planned workout is completed manually', async () => {
      const saved = await scenario('none')
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.revision.planId,
        baseRevisionId: saved.revision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: refresh.id,
        expectedVersion: refresh.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect((await validatePlanExportArtifact(owner, check))?.requestId).toBe(artifact.requestId)
      await prisma.plannedWorkout.update({
        where: { id: saved.content.workouts[1].workoutId },
        data: { completedAt: new Date(), completionAt: new Date(), completionFromActivity: false },
      })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
    }, 30000)

    it('uses the latest skipped assessment consistently for initial export and import', async () => {
      const saved = await scenario('preplan')
      const old = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      await prisma.goalAssessment.create({
        data: {
          userId: owner.userId,
          goalId,
          policyVersion: old.policyVersion,
          status: 'SKIPPED',
          scheduledDate: old.scheduledDate,
          timezone: old.timezone,
          definition: old.definition!,
          createdAt: new Date(old.createdAt.getTime() + 1000),
        },
      })
      const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const artifact = await issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      expect(request.trainingContext.prePlanAssessment).toBeUndefined()
      const response = {
        schemaVersion: 2,
        mode: 'initial',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        macroPlan: adaptiveMacroFixture(saved.content.macroPlan.startDate),
        detailWindow: saved.content.detailWindow,
        workouts: saved.content.workouts.map((workout) => ({
          workoutId: randomUUID(),
          scheduledDate: workout.scheduledDate,
          definition: workout.definition,
        })),
      }
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({ valid: true })
    }, 30000)

    it('invalidates a cached initial request when its assessment feedback changes', async () => {
      const saved = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      if (!assessment.activityId) throw new Error('Assessment activity required')
      const initial = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const artifact = await issuePlanExport(owner, {
        draftId: initial.id,
        expectedVersion: initial.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
      })
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      expect(await validatePlanExportArtifact(owner, check)).toEqual(artifact)
      await saveWorkoutFeedback(owner, {
        planId: saved.revision.planId,
        expectedRevisionId: saved.revision.id,
        workoutId: assessment.id,
        activityId: assessment.activityId,
        feedback: { effort: 'comfortable', discomfort: false, stoppedEarly: false },
      })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
      await saveWorkoutFeedback(owner, {
        planId: saved.revision.planId,
        expectedRevisionId: saved.revision.id,
        workoutId: assessment.id,
        activityId: assessment.activityId,
        feedback: null,
      })
      expect(await validatePlanExportArtifact(owner, check)).toBeNull()
    }, 30000)

    it('excludes assessment feedback without consent and keeps the cached request valid when feedback changes', async () => {
      const saved = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      if (!assessment.activityId) throw new Error('Assessment activity required')
      const initial = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const artifact = await issuePlanExport(owner, {
        draftId: initial.id,
        expectedVersion: initial.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: { ...feedbackExportConsent, assessmentFeedback: false },
      })
      const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      expect(request.consent.assessmentFeedback).toBe(false)
      expect(request.trainingContext.prePlanAssessment?.feedback).toBeUndefined()
      if (!artifact.sourceRevision) throw new Error('Source revision required')
      const check = { requestId: artifact.requestId, sourceRevision: artifact.sourceRevision }
      await saveWorkoutFeedback(owner, {
        planId: saved.revision.planId,
        expectedRevisionId: saved.revision.id,
        workoutId: assessment.id,
        activityId: assessment.activityId,
        feedback: { effort: 'comfortable', discomfort: false, stoppedEarly: false },
      })
      expect(await validatePlanExportArtifact(owner, check)).toEqual(artifact)
    }, 30000)

    it('retains partial workout feedback and rejects a request after the feedback changes', async () => {
      const s = await scenario('preplan')
      const initial = (await getPlanAssessment(owner, s.revision.planId))!.result!
      const followUp = await match(s, 1)
      await prisma.activity.updateMany({
        where: { userId: owner.userId, id: { in: [initial.activityId, followUp.id] } },
        data: { distanceMeters: null, avgSpeedMps: null },
      })
      await saveWorkoutFeedback(owner, saveCommand(s, followUp.id, 1))
      const draft = await createPlanRefreshDraft(owner, {
        planId: s.revision.planId,
        baseRevisionId: s.revision.id,
      })
      const request = await issue(draft.id, draft.version)
      if (request.mode !== 'refresh') throw new Error('Refresh required')
      expect(request.trainingContext.planCalibration?.activityIds).toEqual([])
      expect(request.trainingContext.planCalibration?.feedback).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ activityId: followUp.id, effort: 'hard', discomfort: true }),
        ]),
      )
      const response = {
        schemaVersion: 2,
        mode: 'refresh',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        baseRevisionId: s.revision.id,
        baseRevisionNumber: 1,
        macroPlan: adaptiveMacroFixture(s.content.macroPlan.startDate),
        detailWindow: s.content.detailWindow,
        operations: [],
      }
      expect(
        (await previewPlanImport(owner, command(request), JSON.stringify(response))).valid,
      ).toBe(true)
      await saveWorkoutFeedback(owner, {
        ...saveCommand(s, followUp.id, 1),
        feedback: { effort: 'comfortable', discomfort: false, stoppedEarly: false },
      })
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
    }, 30000)
    it('stays conservative if the stored assessment activity has been deleted', async () => {
      const s = await scenario('preplan')
      await prisma.goalAssessment.updateMany({
        where: { userId: owner.userId, goalId },
        data: { activityId: null, result: Prisma.DbNull },
      })
      expect(
        await prisma.$transaction((tx) =>
          calibrationMustStayConservative(tx, owner, s.revision.planId),
        ),
      ).toBe(true)
      expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
        status: 'awaiting_match',
        result: null,
      })
    }, 30000)
    it('keeps the assessment available for another plan and recovers earlier unlinked revisions', async () => {
      const first = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const request = await issue(draft.id, draft.version)
      if (request.mode !== 'initial') throw new Error('Initial request required')
      const content = contentFixture()
      const response = {
        schemaVersion: 2,
        mode: 'initial',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        macroPlan: adaptiveMacroFixture(content.macroPlan.startDate),
        detailWindow: content.detailWindow,
        workouts: content.workouts.map((workout) => ({
          workoutId: randomUUID(),
          scheduledDate: workout.scheduledDate,
          definition: workout.definition,
        })),
      }
      await prisma.activity.update({
        where: { id: assessment.activityId! },
        data: { distanceMeters: 3500 },
      })
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
      expect(
        await approvePlanImport(
          owner,
          { ...command(request), approve: true, acknowledgedWarningIds: [] },
          JSON.stringify(response),
        ),
      ).toMatchObject({ approved: false })
      await prisma.activity.update({
        where: { id: assessment.activityId! },
        data: { distanceMeters: 4000 },
      })
      const feedbackCommand = {
        planId: first.revision.planId,
        expectedRevisionId: first.revision.id,
        workoutId: assessment.id,
        activityId: assessment.activityId!,
        feedback: { effort: 'comfortable', discomfort: false, stoppedEarly: false },
      }
      await expect(saveWorkoutFeedback(other, feedbackCommand)).rejects.toThrow()
      await saveWorkoutFeedback(owner, feedbackCommand)
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
      expect(
        await approvePlanImport(
          owner,
          { ...command(request), approve: true, acknowledgedWarningIds: [] },
          JSON.stringify(response),
        ),
      ).toMatchObject({ approved: false })
      await saveWorkoutFeedback(owner, {
        ...feedbackCommand,
        feedback: { effort: 'hard', discomfort: true, stoppedEarly: true },
      })
      const saved = await approve(request, response)
      if (!saved.approved) throw new Error(JSON.stringify(saved.validation))
      const revision = await prisma.planRevision.findUniqueOrThrow({
        where: { id: saved.revisionId },
      })
      expect(planSnapshotSchema.parse(revision.snapshot).prePlanAssessmentId).toBe(assessment.id)
      expect(await getPlanAssessment(owner, saved.planId)).toMatchObject({
        result: { activityId: assessment.activityId },
      })
      expect(saved.planId).not.toBe(first.revision.planId)
      const refresh = await createPlanRefreshDraft(owner, {
        planId: saved.planId,
        baseRevisionId: saved.revisionId,
      })
      const refreshedRequest = await issue(refresh.id, refresh.version)
      expect(refreshedRequest.trainingContext.planCalibration?.feedback).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ activityId: assessment.activityId, effort: 'hard' }),
        ]),
      )
      const legacyDraft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      await issue(legacyDraft.id, legacyDraft.version)
      const legacyContent = contentFixture()
      legacyContent.workouts = legacyContent.workouts.map((workout) => ({
        ...workout,
        workoutId: randomUUID(),
      }))
      const validated = await ready(legacyDraft.id, legacyContent)
      const legacy = await approvePlanDraft(owner, {
        draftId: legacyDraft.id,
        expectedVersion: validated.version,
        expectedRevisionId: null,
        approve: true,
      })
      expect(planSnapshotSchema.parse(legacy.snapshot).prePlanAssessmentId).toBeUndefined()
      expect(await getPlanAssessment(owner, legacy.planId)).toMatchObject({
        result: { activityId: assessment.activityId },
      })
      expect(
        await prisma.$transaction((tx) =>
          calibrationMustStayConservative(tx, owner, legacy.planId),
        ),
      ).toBe(true)
      await expect(getPlanAssessment(other, legacy.planId)).rejects.toThrow()
    }, 30000)
    it('rejects an old initial request when shared running ability changes after a new assessment', async () => {
      const first = await scenario('preplan')
      const original = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      await prisma.goalAssessment.update({
        where: { id: original.id },
        data: { continuousRunning: 'yes' },
      })
      const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const consent = {
        ...feedbackExportConsent,
        recordedActivityMetrics: false,
        athleteReport: true,
      }
      const issueInitial = async (chosenConsent: typeof consent) => {
        const artifact = await issuePlanExport(owner, {
          draftId: draft.id,
          expectedVersion: draft.version,
          allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
          consent: chosenConsent,
        })
        return exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      }
      const responseFor = (request: ExchangeRequest) => {
        const content = contentFixture()
        return {
          schemaVersion: 2,
          mode: 'initial',
          requestId: request.requestId,
          draftVersion: request.draft.version,
          macroPlan: adaptiveMacroFixture(content.macroPlan.startDate),
          detailWindow: content.detailWindow,
          workouts: content.workouts.map((workout) => ({
            workoutId: randomUUID(),
            scheduledDate: workout.scheduledDate,
            definition: workout.definition,
          })),
        }
      }
      const request = await issueInitial(consent)
      expect(request.trainingContext.prePlanAssessment).toMatchObject({
        continuousRunning: 'yes',
        feedback: { effort: 'hard', discomfort: true, stoppedEarly: true },
      })
      expect(request.trainingContext.prePlanAssessment?.observation).toBeUndefined()
      const response = responseFor(request)
      expect(
        (await previewPlanImport(owner, command(request), JSON.stringify(response))).valid,
      ).toBe(true)
      await deleteAllImportedGarminData(owner)
      const next = await startPrePlanAssessment(owner, {
        goalId,
        draftId: draft.id,
        createNewPlan: true,
        browserTimezone: 'UTC',
        continuousRunning: 'no',
      })
      await prisma.integrationConnection.create({
        data: {
          userId: owner.userId,
          provider: 'GARMIN',
          authMethod: 'API_KEY',
          status: 'CONNECTED',
          externalAccountId: `${prefix}-${owner.userId}`,
        },
      })
      const run = await prisma.activity.create({
        data: {
          userId: owner.userId,
          sourceProvider: 'GARMIN',
          garminAccountId: `${prefix}-${owner.userId}`,
          sportType: 'RUNNING',
          startedAt: new Date(),
          listStartedAt: new Date(),
          totalMs: BigInt(1200000),
          elapsedMs: BigInt(1200000),
          distanceMeters: 2000,
        },
      })
      await recordPrePlanAssessmentActivity(
        owner,
        next.id,
        run.id,
        { effort: 'hard', discomfort: true, stoppedEarly: true },
        new Date(Date.now() + 1000),
      )
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
      expect(
        await approvePlanImport(
          owner,
          { ...command(request), approve: true, acknowledgedWarningIds: [] },
          JSON.stringify(response),
        ),
      ).toMatchObject({ approved: false })
      expect((await prisma.planDraft.findUniqueOrThrow({ where: { id: draft.id } })).state).toBe(
        'DRAFT',
      )
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: first.revision.planId } }))
          .currentRevisionId,
      ).toBe(first.revision.id)
      const withheld = await issueInitial({ ...consent, athleteReport: false })
      const withheldResponse = responseFor(withheld)
      expect(withheld.trainingContext.prePlanAssessment?.continuousRunning).toBeUndefined()
      expect(
        (await previewPlanImport(owner, command(withheld), JSON.stringify(withheldResponse))).valid,
      ).toBe(true)
      await prisma.goalAssessment.update({
        where: { id: next.id },
        data: { continuousRunning: 'yes' },
      })
      expect(
        (await previewPlanImport(owner, command(withheld), JSON.stringify(withheldResponse))).valid,
      ).toBe(true)
    }, 30000)

    it('starts a new assessment after Garmin data deletion without rewriting the earlier plan', async () => {
      const first = await scenario('preplan')
      const original = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      const snapshot = first.revision.snapshot
      await deleteAllImportedGarminData(owner)
      await expect(startPrePlanAssessment(other, { goalId, createNewPlan: true })).rejects.toThrow()
      const [next, repeated] = await Promise.all([
        startPrePlanAssessment(owner, { goalId, createNewPlan: true, browserTimezone: 'UTC' }),
        startPrePlanAssessment(owner, { goalId, createNewPlan: true, browserTimezone: 'UTC' }),
      ])
      expect(repeated.id).toBe(next.id)
      expect(next.id).not.toBe(original.id)
      expect(next.status).toBe('PENDING')
      await expect(
        prisma.goalAssessment.create({
          data: {
            userId: owner.userId,
            goalId,
            policyVersion: next.policyVersion,
            status: 'PENDING',
            scheduledDate: next.scheduledDate,
            timezone: next.timezone,
            definition: {},
          },
        }),
      ).rejects.toThrow()
      expect((await getPrePlanAssessment(owner, goalId))?.id).toBe(next.id)
      expect(await listPrePlanAssessmentStates(owner)).toContainEqual({
        goalId,
        recorded: false,
        pending: true,
      })
      expect(await prisma.goalAssessment.count({ where: { userId: owner.userId, goalId } })).toBe(2)
      expect(
        await prisma.goalAssessment.findUniqueOrThrow({ where: { id: original.id } }),
      ).toMatchObject({ status: 'PLAN_CREATED', activityId: null })
      expect(
        await prisma.trainingPlan.findUniqueOrThrow({ where: { id: first.revision.planId } }),
      ).toMatchObject({ goalAssessmentId: original.id, currentRevisionId: first.revision.id })
      expect(
        (await prisma.planRevision.findUniqueOrThrow({ where: { id: first.revision.id } }))
          .snapshot,
      ).toEqual(snapshot)
      expect(await getPlanAssessment(owner, first.revision.planId)).toMatchObject({
        status: 'awaiting_match',
        result: null,
      })
      await prisma.integrationConnection.create({
        data: {
          userId: owner.userId,
          provider: 'GARMIN',
          authMethod: 'API_KEY',
          status: 'CONNECTED',
          externalAccountId: `${prefix}-${owner.userId}`,
        },
      })
      const run = await prisma.activity.create({
        data: {
          userId: owner.userId,
          sourceProvider: 'GARMIN',
          garminAccountId: `${prefix}-${owner.userId}`,
          sportType: 'RUNNING',
          startedAt: new Date(),
          listStartedAt: new Date(),
          totalMs: BigInt(1200000),
          elapsedMs: BigInt(1200000),
          distanceMeters: 2000,
        },
      })
      await expect(recordPrePlanAssessmentActivity(other, next.id, run.id)).rejects.toThrow()
      await recordPrePlanAssessmentActivity(
        owner,
        next.id,
        run.id,
        { effort: 'easy' },
        new Date(Date.now() + 1000),
      )
      expect(await listPrePlanAssessmentStates(owner)).toContainEqual({
        goalId,
        recorded: true,
        pending: false,
      })
      expect(await getPlanAssessment(owner, first.revision.planId)).toMatchObject({
        status: 'awaiting_match',
        result: null,
      })
      expect((await getPrePlanAssessment(owner, goalId))?.id).toBe(next.id)
      const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const request = await issue(draft.id, draft.version)
      const content = contentFixture()
      const response = {
        schemaVersion: 2,
        mode: 'initial',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        macroPlan: adaptiveMacroFixture(content.macroPlan.startDate),
        detailWindow: content.detailWindow,
        workouts: content.workouts.map((workout) => ({
          workoutId: randomUUID(),
          scheduledDate: workout.scheduledDate,
          definition: workout.definition,
        })),
      }
      const saved = await approve(request, response)
      if (!saved.approved) throw new Error('Expected the new assessment plan to be approved')
      expect(saved.planId).not.toBe(first.revision.planId)
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: saved.planId } }))
          .goalAssessmentId,
      ).toBe(next.id)
      expect((await getPlanAssessment(owner, first.revision.planId))?.result).toBeNull()
      expect((await getPlanAssessment(owner, saved.planId))?.result?.activityId).toBe(run.id)
    }, 30000)

    it('exports all 200 workout feedback records plus the separate assessment', async () => {
      const first = await scenario('preplan')
      const assessment = await prisma.goalAssessment.findFirstOrThrow({
        where: { userId: owner.userId, goalId },
      })
      const existing = first.content.workouts.map((workout) => workout.workoutId)
      const items = Array.from({ length: 200 }, (_, index) => ({
        workoutId: existing[index] ?? randomUUID(),
        activityId: randomUUID(),
      }))
      const startedAt = new Date(Date.now() - 86400000 * 30)
      await prisma.activity.createMany({
        data: items.map(({ activityId }) => ({
          id: activityId,
          userId: owner.userId,
          sourceProvider: 'GARMIN' as const,
          garminAccountId: `${prefix}-${owner.userId}`,
          sportType: 'RUNNING',
          startedAt,
          listStartedAt: startedAt,
          totalMs: BigInt(1800000),
          elapsedMs: BigInt(1900000),
          distanceMeters: 4000,
        })),
      })
      for (const item of items.slice(0, existing.length)) {
        await prisma.plannedWorkout.update({
          where: { id: item.workoutId },
          data: {
            completedActivityId: item.activityId,
            completionAt: startedAt,
            completedAt: startedAt,
            lockedAt: startedAt,
            completionFromActivity: true,
          },
        })
      }
      await prisma.plannedWorkout.createMany({
        data: items.slice(existing.length).map((item) => ({
          id: item.workoutId,
          userId: owner.userId,
          planId: first.revision.planId,
          completedActivityId: item.activityId,
          completionAt: startedAt,
          completedAt: startedAt,
          lockedAt: startedAt,
          completionFromActivity: true,
        })),
      })
      const historyDraft = await createPlanRefreshDraft(owner, {
        planId: first.revision.planId,
        baseRevisionId: first.revision.id,
      })
      await ready(historyDraft.id, first.content)
      const historicRevision = await prisma.$transaction((tx) =>
        appendApprovedRevision(tx, owner, {
          planId: first.revision.planId,
          goalId,
          draftId: historyDraft.id,
          parent: first.revision,
          snapshot: planSnapshotSchema.parse(first.revision.snapshot),
          knownIds: new Set(items.map((item) => item.workoutId)),
          workouts: [
            ...first.content.workouts.map((workout) => ({ ...workout, timezone: 'UTC' })),
            ...items.slice(existing.length).map((item) => ({
              workoutId: item.workoutId,
              scheduledDate: startedAt.toISOString().slice(0, 10),
              timezone: 'UTC',
              definition: definitionFixture,
              cancelled: false,
            })),
          ],
        }),
      )
      await prisma.workoutFeedback.createMany({
        data: items.map((item) => ({
          userId: owner.userId,
          planId: first.revision.planId,
          workoutId: item.workoutId,
          activityId: item.activityId,
          effort: 'hard',
          discomfort: true,
          stoppedEarly: true,
        })),
      })
      const consent = { ...feedbackExportConsent, recordedActivityMetrics: false }
      const context = await calibration(first.revision.planId, consent)
      expect(context?.observations).toEqual([])
      expect(context?.feedback).toHaveLength(201)
      expect(new Set(context?.feedback?.map((item) => item.activityId))).toEqual(
        new Set([assessment.activityId, ...items.map((item) => item.activityId)]),
      )
      const draft = await createPlanRefreshDraft(owner, {
        planId: first.revision.planId,
        baseRevisionId: historicRevision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent,
      })
      const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      expect(request.trainingContext.planCalibration?.feedback).toHaveLength(201)
      expect(artifact.bytes).toBeLessThan(262144)
      const response = {
        schemaVersion: 2,
        mode: 'refresh',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        baseRevisionId: historicRevision.id,
        baseRevisionNumber: historicRevision.revisionNumber,
        macroPlan: adaptiveMacroFixture(first.content.macroPlan.startDate),
        detailWindow: first.content.detailWindow,
        operations: [],
      }
      expect(
        (await previewPlanImport(owner, command(request), JSON.stringify(response))).valid,
      ).toBe(true)
      const last = context!.feedback![200]
      if (last.workoutId === assessment.id) {
        await prisma.goalAssessment.update({
          where: { id: assessment.id },
          data: { effort: 'easy' },
        })
      } else {
        await prisma.workoutFeedback.update({
          where: {
            userId_workoutId_activityId: {
              userId: owner.userId,
              workoutId: last.workoutId,
              activityId: last.activityId,
            },
          },
          data: { effort: 'easy' },
        })
      }
      expect((await calibration(first.revision.planId, consent))?.evidenceKey).not.toBe(
        context?.evidenceKey,
      )
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
      await expect(
        prisma.$transaction((tx) =>
          planCalibrationForExport(tx, other, first.revision.planId, consent, new Date()),
        ),
      ).rejects.toThrow()
    }, 60000)

    it('exports saved workout feedback even when a plan has no assessment', async () => {
      const first = await scenario('none')
      const run = await match(first, 1)
      await saveWorkoutFeedback(owner, saveCommand(first, run.id, 1))
      expect(await getPlanAssessment(owner, first.revision.planId)).toBeNull()
      const context = await calibration(first.revision.planId, {
        ...feedbackExportConsent,
        recordedActivityMetrics: false,
      })
      expect(context).toMatchObject({
        activityIds: [],
        observations: [],
        feedback: [
          expect.objectContaining({
            activityId: run.id,
            effort: 'hard',
            discomfort: true,
            stoppedEarly: true,
          }),
        ],
      })
      await expect(getPlanAssessment(other, first.revision.planId)).rejects.toThrow()
    }, 30000)

    it('exports saved follow-up feedback without sharing activity metrics and rejects stale feedback', async () => {
      const first = await scenario('preplan')
      const run = await match(first, 1)
      await saveWorkoutFeedback(owner, saveCommand(first, run.id, 1))
      const draft = await createPlanRefreshDraft(owner, {
        planId: first.revision.planId,
        baseRevisionId: first.revision.id,
      })
      const artifact = await issuePlanExport(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: { ...feedbackExportConsent, recordedActivityMetrics: false },
      })
      const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      expect(request.trainingContext.planCalibration).toMatchObject({
        activityIds: [],
        observations: [],
        feedback: expect.arrayContaining([
          expect.objectContaining({
            activityId: run.id,
            effort: 'hard',
            discomfort: true,
            stoppedEarly: true,
          }),
        ]),
      })
      const forged = structuredClone(request)
      if (!forged.trainingContext.planCalibration) throw new Error('Calibration required')
      forged.trainingContext.planCalibration.activityIds = [run.id]
      expect(exchangeRequestSchema.safeParse(forged).success).toBe(false)
      const response = {
        schemaVersion: 2,
        mode: 'refresh',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        baseRevisionId: first.revision.id,
        baseRevisionNumber: 1,
        macroPlan: adaptiveMacroFixture(first.content.macroPlan.startDate),
        detailWindow: first.content.detailWindow,
        operations: [],
      }
      expect(
        (await previewPlanImport(owner, command(request), JSON.stringify(response))).valid,
      ).toBe(true)
      await saveWorkoutFeedback(owner, {
        ...saveCommand(first, run.id, 1),
        feedback: { effort: 'easy', discomfort: false, stoppedEarly: false },
      })
      expect(
        await previewPlanImport(owner, command(request), JSON.stringify(response)),
      ).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ code: 'stale_request' })],
      })
    }, 30000)

    it('starts a separate plan assessment when explicitly chosen for a goal with an active plan', async () => {
      const s = await scenario('skipped')
      await prisma.activity.deleteMany({ where: { userId: owner.userId } })
      await prisma.syncCursor.deleteMany({ where: { userId: owner.userId } })
      await expect(startPrePlanAssessment(owner, { goalId })).rejects.toThrow(/active plan/i)
      const assessment = await startPrePlanAssessment(owner, { goalId, createNewPlan: true })
      expect(assessment.status).toBe('PENDING')
      expect(
        await prisma.trainingPlan.findFirst({
          where: { userId: owner.userId, id: s.revision.planId },
        }),
      ).toMatchObject({ currentRevisionId: s.revision.id })
    }, 30000)
    function command(request: ExchangeRequest) {
      return { goalId, draftId: request.draft.draftId, requestId: request.requestId }
    }
    async function approve(request: ExchangeRequest, response: unknown) {
      const text = JSON.stringify(response)
      const preview = await previewPlanImport(owner, command(request), text)
      if (!preview.valid) throw new Error(JSON.stringify(preview.errors))
      return approvePlanImport(
        owner,
        {
          ...command(request),
          approve: true,
          acknowledgedWarningIds: preview.preview.warnings.map((warning) => warning.id),
        },
        text,
      )
    }
    async function issue(draftId: string, version: number, initialAssessment?: boolean) {
      const artifact = await issuePlanExport(owner, {
        draftId,
        expectedVersion: version,
        allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
        consent: feedbackExportConsent,
        ...(initialAssessment === false ? { initialAssessment } : {}),
      })
      const request = exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
      if (!initialAssessment || request.mode !== 'initial') return request
      const legacy = exchangeRequestSchema.parse({
        ...request,
        requestId: randomUUID(),
        assessmentChoice: 'included',
        initialAssessment: initialAssessmentPrescription(
          randomUUID(),
          request.allowedDetailWindow.startDate,
          constraintsFixture,
        ),
      })
      await prisma.planExchangeRequest.create({
        data: {
          id: legacy.requestId,
          userId: owner.userId,
          goalId,
          draftId,
          draftVersion: version,
          schemaVersion: legacy.schemaVersion,
          generatedAt: new Date(legacy.generatedAt),
          snapshot: legacy,
        },
      })
      return legacy
    }

    it('accepts previously issued assessment workouts without allowing new embedded assessments', async () => {
      const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      const request = await issue(draft.id, draft.version, true)
      if (request.mode !== 'initial' || !request.initialAssessment)
        throw new Error('Assessment missing')
      const content = contentFixture()
      const response = {
        schemaVersion: 2,
        mode: 'initial',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        macroPlan: adaptiveMacroFixture(content.macroPlan.startDate),
        detailWindow: content.detailWindow,
        workouts: [
          {
            workoutId: request.initialAssessment.workoutId,
            scheduledDate: request.initialAssessment.scheduledDate,
            definition: request.initialAssessment.definition,
          },
        ],
      }
      const bad = await previewPlanImport(
        owner,
        command(request),
        JSON.stringify({
          ...response,
          workouts: [{ ...response.workouts[0], definition: definitionFixture }],
        }),
      )
      expect(bad).toMatchObject({
        valid: false,
        errors: expect.arrayContaining([
          expect.objectContaining({ code: 'assessment_progression' }),
        ]),
      })
      expect(await prisma.planRevision.count({ where: { userId: owner.userId } })).toBe(0)
      const result = await approve(request, response)
      if (!result.approved) throw new Error(JSON.stringify(result.validation))
      const saved = await prisma.planRevision.findUniqueOrThrow({
        where: { id: result.revisionId },
      })
      expect(planSnapshotSchema.parse(saved.snapshot).initialAssessment).toMatchObject({
        selection: 'included',
        workoutId: request.initialAssessment.workoutId,
      })
      expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
      const another = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
      await expect(
        issuePlanExport(owner, {
          draftId: another.id,
          expectedVersion: another.version,
          allowedDetailWindow: { startDate: '2090-01-01', endDate: '2090-01-28' },
          consent: feedbackExportConsent,
          initialAssessment: true,
        }),
      ).rejects.toThrow(/assessment separately/i)
      expect((await issue(another.id, another.version, false)).mode).toBe('initial')
    }, 30000)

    it('requires manual matching; Keep is idempotent across edits, resync, timezone and FIT enrichment; two more sessions allow refinement', async () => {
      const s = await scenario()
      const unlinked = await activity()
      expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
        status: 'planned',
        refinement: { available: false },
      })
      await linkActivity(owner, {
        activityId: unlinked.id,
        expectedWorkoutId: null,
        planId: s.revision.planId,
        expectedRevisionId: s.revision.id,
        workoutId: s.content.workouts[0].workoutId,
      })
      const view = (await getPlanAssessment(owner, s.revision.planId))!
      expect(view).toMatchObject({
        status: 'completed',
        result: { averageHrBpm: null, reliable: true },
        refinement: { available: true, confidence: 'low' },
      })
      const keep = {
        planId: s.revision.planId,
        expectedRevisionId: s.revision.id,
        evidenceKey: view.refinement.evidenceKey,
      }
      await keepCurrentPlan(owner, keep)
      await keepCurrentPlan(owner, keep)
      const keptKey = (await getPlanAssessment(owner, s.revision.planId))!.refinement.evidenceKey
      await prisma.activity.update({
        where: { id: unlinked.id },
        data: {
          avgHrBpm: 145,
          distanceMeters: 4100,
          sourceTimezone: 'Pacific/Honolulu',
          startedAt: new Date(unlinked.startedAt.getTime() - 3600000),
        },
      })
      await prisma.activityLap.create({
        data: {
          userId: owner.userId,
          activityId: unlinked.id,
          lapIndex: 0,
          distanceMeters: 1000,
          timerMs: BigInt(450000),
          sourceRecordType: 'FIT_LAP',
        },
      })
      const after = (await getPlanAssessment(owner, s.revision.planId))!
      expect(after.refinement.evidenceKey).toBe(keptKey)
      expect(after.refinement).toMatchObject({ available: false, newRuns: 0, confidence: 'low' })
      await keepCurrentPlan(owner, keep)
      await match(s, 1)
      expect((await getPlanAssessment(owner, s.revision.planId))?.refinement.available).toBe(false)
      await match(s, 2)
      expect((await getPlanAssessment(owner, s.revision.planId))?.refinement).toMatchObject({
        available: true,
        stage: 'follow_up',
        confidence: 'moderate',
        newRuns: 2,
      })
      expect(await prisma.planRevision.count({ where: { planId: s.revision.planId } })).toBe(1)
      expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
      expect(
        (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: s.revision.planId } })).status,
      ).toBe('ACTIVE')
    }, 30000)

    it('keeps feedback separate from observed quality and honors metric/HR/lap choices', async () => {
      const s = await scenario(),
        a = await match(s)
      const before = await calibration(s.revision.planId, {
        ...feedbackExportConsent,
        assessmentFeedback: false,
      })
      expect(before?.feedback).toBeUndefined()
      await saveWorkoutFeedback(owner, saveCommand(s, a.id))
      expect(
        await calibration(s.revision.planId, {
          ...feedbackExportConsent,
          assessmentFeedback: false,
        }),
      ).toEqual(before)
      expect((await getPlanAssessment(owner, s.revision.planId))?.refinement).toMatchObject({
        available: false,
        caution: true,
      })
      const opted = await calibration(s.revision.planId, {
        ...feedbackExportConsent,
        assessmentFeedback: true,
        activityHeartRate: false,
        recordedLaps: false,
      })
      expect(opted?.feedback).toEqual([
        expect.objectContaining({ effort: 'hard', discomfort: true, stoppedEarly: true }),
      ])
      expect(opted?.observations[0]).toMatchObject({
        averageHrBpm: null,
        maxHrBpm: null,
        splits: [],
      })
      expect(
        await calibration(s.revision.planId, {
          ...feedbackExportConsent,
          recordedActivityMetrics: false,
          assessmentFeedback: true,
        }),
      ).toMatchObject({
        observations: [],
        activityIds: [],
        feedback: [
          expect.objectContaining({ effort: 'hard', discomfort: true, stoppedEarly: true }),
        ],
      })
      expect((await exportAccount(owner)).workoutFeedback).toHaveLength(1)
      expect((await exportAccount(other)).workoutFeedback).toHaveLength(0)
      await saveWorkoutFeedback(owner, { ...saveCommand(s, a.id), feedback: null })
      expect((await getPlanAssessment(owner, s.revision.planId))?.feedback).toBeNull()
    }, 30000)

    it('rejects different-user admin access, fabricated owner contexts, foreign feedback IDs and stale revisions', async () => {
      const s = await scenario(),
        a = await match(s),
        foreign = await activity(0, other.userId)
      await expect(getPlanAssessment(other, s.revision.planId)).rejects.toThrow(/not found/i)
      await expect(getPlanAssessment({ userId: owner.userId }, s.revision.planId)).rejects.toThrow(
        /Verified owner/,
      )
      await expect(saveWorkoutFeedback(other, saveCommand(s, a.id))).rejects.toThrow(/not found/i)
      await expect(
        saveWorkoutFeedback(owner, { ...saveCommand(s, a.id), activityId: foreign.id }),
      ).rejects.toThrow(/not found/i)
      await expect(
        saveWorkoutFeedback(owner, { ...saveCommand(s, a.id), expectedRevisionId: randomUUID() }),
      ).rejects.toThrow(/changed/)
      await expect(
        prisma.workoutFeedback.create({
          data: {
            userId: owner.userId,
            planId: s.revision.planId,
            workoutId: s.content.workouts[0].workoutId,
            activityId: foreign.id,
          },
        }),
      ).rejects.toMatchObject({ code: 'P2003' })
      await expect(
        prisma.planRefinementState.create({
          data: { userId: other.userId, planId: s.revision.planId, evidenceKey: 'a'.repeat(64) },
        }),
      ).rejects.toMatchObject({ code: 'P2003' })
    }, 30000)

    it('does not refine failed/short/future/abandoned results, or manually completed workouts without a visible match', async () => {
      const s = await scenario(),
        a = await match(s)
      await prisma.activity.update({
        where: { id: a.id },
        data: { totalMs: BigInt(60000), distanceMeters: 100 },
      })
      expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
        status: 'incomplete',
        refinement: { available: false },
      })
      await prisma.activity.update({
        where: { id: a.id },
        data: { startedAt: new Date(Date.now() + 86400000) },
      })
      expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
        status: 'awaiting_match',
        result: null,
        refinement: { available: false },
      })
      await unlinkActivity(owner, {
        activityId: a.id,
        expectedWorkoutId: s.content.workouts[0].workoutId,
      })
      expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
        status: 'awaiting_match',
        result: null,
        refinement: { available: false },
      })
    }, 30000)

    it('skipped assessments wait for three matched sessions and ignore duplicate logical activities', async () => {
      const s = await scenario('skipped')
      const a = await match(s, 1),
        b = await match(s, 2)
      expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
        status: 'skipped',
        refinement: { available: false },
      })
      const c = await match(s, 3)
      expect((await getPlanAssessment(owner, s.revision.planId))?.refinement).toMatchObject({
        available: true,
        confidence: 'moderate',
        newRuns: 3,
      })
      await prisma.activityDuplicateCandidate.createMany({
        data: [
          [a.id, b.id],
          [b.id, c.id],
        ].map((pair) => {
          const [firstActivityId, secondActivityId] = pair.sort()
          return { userId: owner.userId, firstActivityId, secondActivityId }
        }),
      })
      expect((await getPlanAssessment(owner, s.revision.planId))?.refinement).toMatchObject({
        available: false,
        newRuns: 1,
      })
    }, 30000)

    it('saves calibration on the same plan, preserves completed history, and rechecks conservative progression at approval', async () => {
      const s = await scenario(),
        a = await match(s)
      const original = await prisma.planRevision.findUniqueOrThrow({
        where: { id: s.revision.id },
        include: { workouts: true },
      })
      const draft = await createPlanRefreshDraft(owner, {
        planId: s.revision.planId,
        baseRevisionId: s.revision.id,
      })
      const request = await issue(draft.id, draft.version)
      if (request.mode !== 'refresh') throw new Error('Refresh required')
      expect(request.trainingContext.planCalibration?.activityIds).toEqual([a.id])
      const response = {
        schemaVersion: 2,
        mode: 'refresh',
        requestId: request.requestId,
        draftVersion: request.draft.version,
        baseRevisionId: s.revision.id,
        baseRevisionNumber: 1,
        macroPlan: adaptiveMacroFixture(s.content.macroPlan.startDate),
        detailWindow: s.content.detailWindow,
        operations: [],
      }
      const result = await approve(request, response)
      if (!result.approved) throw new Error(JSON.stringify(result.validation))
      expect(result.planId).toBe(s.revision.planId)
      expect(result.revisionNumber).toBe(2)
      expect(
        await getPlanAssessment(owner, s.revision.planId, new Date(), s.revision.id),
      ).toMatchObject({ active: false, revisionId: s.revision.id })
      expect(
        await prisma.planRevision.findUniqueOrThrow({
          where: { id: s.revision.id },
          include: { workouts: true },
        }),
      ).toEqual(original)
      expect((await getPlanAssessment(owner, s.revision.planId))?.refinement.available).toBe(false)
      const next = await createPlanRefreshDraft(owner, {
        planId: result.planId,
        baseRevisionId: result.revisionId,
      })
      const changed = structuredClone(s.content)
      changed.workouts[1].definition = {
        ...definitionFixture,
        steps: [
          {
            type: 'step',
            termination: { type: 'time', durationSeconds: 2400 },
            target: { type: 'free' },
          },
        ],
      }
      const generated = await saveGeneratedPlan(
        owner,
        { draftId: next.id, expectedVersion: 0 },
        changed,
      )
      await expect(
        validateGeneratedPlan(owner, { draftId: next.id, expectedVersion: generated.version }),
      ).rejects.toThrow(/conservative/)
      expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(0)
    }, 30000)

    it('rejects stale evidence choices, hides replaced-account data and cascades private feedback on deletion', async () => {
      const s = await scenario(),
        a = await match(s)
      await saveWorkoutFeedback(owner, {
        ...saveCommand(s, a.id),
        feedback: { effort: 'easy', discomfort: null, stoppedEarly: null },
      })
      await expect(
        keepCurrentPlan(owner, {
          planId: s.revision.planId,
          expectedRevisionId: s.revision.id,
          evidenceKey: 'f'.repeat(64),
        }),
      ).rejects.toThrow(/changed/)
      await prisma.integrationConnection.update({
        where: { userId_provider: { userId: owner.userId, provider: 'GARMIN' } },
        data: { externalAccountId: `${prefix}-replacement` },
      })
      expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
        result: null,
        refinement: { available: false },
      })
      await expect(saveWorkoutFeedback(owner, saveCommand(s, a.id))).rejects.toThrow(/not found/i)
      await prisma.integrationConnection.update({
        where: { userId_provider: { userId: owner.userId, provider: 'GARMIN' } },
        data: { externalAccountId: `${prefix}-${owner.userId}` },
      })
      await unlinkActivity(owner, {
        activityId: a.id,
        expectedWorkoutId: s.content.workouts[0].workoutId,
      })
      expect((await getPlanAssessment(owner, s.revision.planId))?.feedback).toBeNull()
      await prisma.activity.delete({ where: { id: a.id } })
      expect(await prisma.workoutFeedback.count({ where: { userId: owner.userId } })).toBe(0)
    }, 30000)

    it.each(['CANCELED', 'COMPLETED'] as const)(
      'preserves %s results read-only and rejects refinement and feedback mutation',
      async (status) => {
        const s = await scenario(),
          a = await match(s)
        const key = (await getPlanAssessment(owner, s.revision.planId))!.refinement.evidenceKey
        await saveWorkoutFeedback(owner, {
          ...saveCommand(s, a.id),
          feedback: { effort: 'easy', discomfort: false, stoppedEarly: false },
        })
        if (status === 'CANCELED')
          await endTrainingPlan(owner, {
            planId: s.revision.planId,
            expectedRevisionId: s.revision.id,
            status: 'CANCELED',
            removeRemoteWorkouts: false,
            confirm: true,
          })
        else
          await prisma.trainingPlan.update({
            where: { id: s.revision.planId },
            data: { status: 'COMPLETED', endedAt: new Date() },
          })
        expect(await getPlanAssessment(owner, s.revision.planId)).toMatchObject({
          active: false,
          result: { activityId: a.id },
          refinement: { available: false },
        })
        await expect(
          keepCurrentPlan(owner, {
            planId: s.revision.planId,
            expectedRevisionId: s.revision.id,
            evidenceKey: key,
          }),
        ).rejects.toThrow(/ended/)
        await expect(saveWorkoutFeedback(owner, saveCommand(s, a.id))).rejects.toThrow(/ended/)
        expect(await calibration(s.revision.planId)).toBeUndefined()
      },
      30000,
    )
  },
)
