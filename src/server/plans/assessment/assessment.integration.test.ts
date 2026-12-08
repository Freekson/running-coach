import { adaptiveMacroFixture } from '../exchange/fixtures'
import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPrismaClient } from '@/server/db/client'
import { getOwnerContext, type OwnerContext } from '@/server/authorization/ownership'
import { defaultExportConsent } from '@/lib/plan-export'
import { exchangeRequestSchema, type ExchangeRequest } from '@/schemas/plan-exchange.v1'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { createPlanDraft } from '../drafts'
import {
  approvePlanDraft,
  createPlanRefreshDraft,
  saveGeneratedPlan,
  validateGeneratedPlan,
} from '../revisions'
import { constraintsFixture, contentFixture, definitionFixture } from '../fixtures'
import { issuePlanExport } from '../exchange/export'
import { approvePlanImport } from '../exchange/approve'
import { previewPlanImport } from '../exchange/import'
import { linkActivity, unlinkActivity } from '@/server/activity/matching'
import { exportAccount } from '@/server/account/export'
import { endTrainingPlan } from '../lifecycle'
import { initialAssessmentPrescription } from './policy'
import {
  getPlanAssessment,
  keepCurrentPlan,
  planCalibrationForExport,
  saveWorkoutFeedback,
} from './service'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))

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
      await prisma.integrationConnection.create({
        data: {
          userId: a.id,
          provider: 'GARMIN',
          authMethod: 'API_KEY',
          status: 'REVOKED',
          externalAccountId: `${prefix}-${a.id}`,
        },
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
    async function scenario(selection: 'included' | 'skipped' = 'included') {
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
      const revision = await approvePlanDraft(
        owner,
        {
          draftId: draft.id,
          expectedVersion: validated.version,
          expectedRevisionId: null,
          approve: true,
        },
        undefined,
        {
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
    async function calibration(planId: string, consent = defaultExportConsent) {
      return prisma.$transaction((tx) =>
        planCalibrationForExport(tx, owner, planId, consent, new Date()),
      )
    }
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
        consent: defaultExportConsent,
        ...(initialAssessment !== undefined ? { initialAssessment } : {}),
      })
      return exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
    }

    it('issues an optional canonical first workout, rejects substitutions, and stores trusted metadata only on explicit approval', async () => {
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
      await expect(issue(another.id, another.version, true)).rejects.toThrow(/already|planned/i)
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

    it('keeps optional feedback private by default without leaking it through observed quality, and honors metric/HR/lap consent', async () => {
      const s = await scenario(),
        a = await match(s)
      const before = await calibration(s.revision.planId)
      expect(before?.feedback).toBeUndefined()
      await saveWorkoutFeedback(owner, saveCommand(s, a.id))
      expect(await calibration(s.revision.planId)).toEqual(before)
      expect((await getPlanAssessment(owner, s.revision.planId))?.refinement).toMatchObject({
        available: false,
        caution: true,
      })
      const opted = await calibration(s.revision.planId, {
        ...defaultExportConsent,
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
          ...defaultExportConsent,
          recordedActivityMetrics: false,
          assessmentFeedback: true,
        }),
      ).toBeUndefined()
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
