'use client'

import { BackLink, BackButton } from '@/components/ui/BackLink'

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from 'react'
import { useRouter } from 'next/navigation'
import { planCalibrationContextSchema } from '@/lib/plan-assessment'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { FormField } from '@/components/ui/FormField'
import { Select } from '@/components/ui/Select'
import { useToast } from '@/components/ui/Toast'
import { toastRedirectPath } from '@/components/ui/Toast/toast-redirect'
import { PlanWizardSkeleton } from './plan-wizard-skeleton'
import { summarizeTrainingChecks } from './plan-review-summary'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { ArrowRight, Check, CircleCheck, Flag, Plus } from 'lucide-react'
import { ConfirmDialog } from '@/components/ui/Dialog'
import type { GoalRecord } from '@/lib/goals'
import {
  evaluateGoalFeasibility,
  evaluateRunningFitnessReadiness,
  hasRecentRecordedActivity,
  type FeasibilityContext,
} from '@/lib/goal-feasibility'
import { GoalFeasibilityFeedback } from '../../../goals/goal-feasibility-feedback'
import type { PlanImportResult } from '@/lib/plan-import'
import type { ApprovedPlanChoice } from '@/lib/plan-refresh'
import type { PlanDraftResume } from '@/lib/plan-export'
import { resolveAthleteTimezone } from '@/lib/plan-constraints'
import { useClientReady } from '@/lib/use-client-ready'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import { EXCHANGE_LIMITS } from '@/schemas/plan-exchange.v1'
import { PlanExportScreen } from '../../../goals/[id]/export/plan-export'
import type { ExportFormState } from '../../../goals/[id]/export/plan-export-state'
import { GoalForm } from '../../../goals/goal-form'
import type { GoalFields } from '../../../goals/goal-view'
import { PlanReview } from './plan-review'
import { PlanPurposeChoice } from './plan-purpose-choice'
import {
  emptyWizard,
  readWizard,
  readResumedWizard,
  reconcileWizardGoal,
  wizardGoalStorageKey,
  wizardStorageKey,
  wizardDraftStorageKey,
  type WizardState,
} from './wizard-state'
import styles from './plan-wizard.module.scss'
import { browserDrafts, deletedDraftKey, removeBrowserDrafts } from '../../../plans/browser-drafts'
import { DraftRecovery } from '../../../plans/draft-recovery'

type Result<T> = { success: true; value: T } | { success: false; error: string }
type ExportProps = ComponentProps<typeof PlanExportScreen>
type ImportCommand = {
  goalId: string | null
  draftId: string
  requestId: string
  acknowledgedWarningIds: string[]
  warningRationale?: string
}
type ReviewedResponse = Pick<ImportCommand, 'goalId' | 'draftId' | 'requestId'> & {
  text: string
  generation: number
}
type Approval = { approved: true; planId: string; revisionId: string; revisionNumber: number }
export type PlanWizardProps = {
  feasibilityContext?: FeasibilityContext
  assessmentAlreadyRecorded?: boolean
  assessmentWasSkipped?: boolean
  assessmentPending?: boolean
  assessmentStates?: {
    goalId: string | null
    assessmentId?: string
    recorded: boolean
    pending: boolean
    skipped?: boolean
  }[]
  returningFromAssessment?: boolean
  onStartAssessment?: (input: {
    goalId: string | null
    draftId?: string
    createNewPlan?: boolean
    restartSkipped?: boolean
  }) => Promise<Result<null | { skipped: true } | { assessmentId: string }>>
  ownerId: string
  goals: GoalRecord[]
  initialGoalId?: string
  initialPurpose?: 'RUNNING_FITNESS'
  resume?: PlanDraftResume
  approvedPlans?: ApprovedPlanChoice[]
  refresh?: ApprovedPlanChoice
  onOpen: ExportProps['onOpen']
  onExport: ExportProps['onPreview']
  onValidateExport?: ExportProps['onValidate']
  onSchedule: ExportProps['onSchedule']
  onCreateGoal: (fields: GoalFields) => Promise<GoalRecord>
  onPreview: (command: ImportCommand, text: string) => Promise<Result<PlanImportResult>>
  onApprove: (
    command: ImportCommand & { approve: true },
    text: string,
    planName?: string,
  ) => Promise<Result<{ approved: false; validation: PlanImportResult } | Approval>>
  onRecover: (
    command: Pick<ImportCommand, 'goalId' | 'draftId' | 'requestId'>,
    text: string,
  ) => Promise<Result<Approval | null>>
}

export function PlanWizard(props: PlanWizardProps) {
  const ready = useClientReady()
  if (!ready) return null
  return (
    <RestoreWizard
      key={`${props.ownerId}:${props.refresh?.id ?? props.initialGoalId ?? 'initial'}:${props.refresh?.paused ?? false}:${props.resume?.setup.draftId ?? ''}:${props.resume?.setup.version ?? ''}`}
      {...props}
    />
  )
}

function RestoreWizard(props: PlanWizardProps) {
  const notify = useToast()
  function readSavedDraft(): WizardState {
    if (props.resume)
      return readResumedWizard(window.localStorage, props.ownerId, props.resume, props.refresh?.id)
    if (props.refresh?.paused)
      return {
        ...emptyWizard,
        goalId: props.refresh.goalId ?? '',
        purpose: props.refresh.goalId ? 'GOAL' : 'RUNNING_FITNESS',
      }
    let saved = readWizard(window.localStorage, wizardStorageKey(props.ownerId, props.refresh?.id))
    if (props.initialPurpose && saved.purpose !== 'RUNNING_FITNESS')
      saved = { ...emptyWizard, purpose: 'RUNNING_FITNESS' }
    if (props.initialGoalId && saved.goalId !== props.initialGoalId) {
      // Preserve the other goal's browser work before the wizard starts saving.
      if (saved.goalId && (saved.setup || saved.exportState || saved.text))
        window.localStorage.setItem(
          wizardGoalStorageKey(props.ownerId, saved.goalId),
          JSON.stringify(saved),
        )
      const selected = readWizard(
        window.localStorage,
        wizardGoalStorageKey(props.ownerId, props.initialGoalId),
      )
      saved =
        selected.goalId === props.initialGoalId
          ? selected
          : { ...emptyWizard, goalId: props.initialGoalId, purpose: 'GOAL' }
    }
    if (
      !props.refresh &&
      saved.step !== 3 &&
      props.approvedPlans?.some((plan) => plan.goalId === saved.goalId)
    )
      saved = { ...saved, step: 1 }
    return props.refresh
      ? {
          ...saved,
          goalId: props.refresh.goalId ?? '',
          purpose: props.refresh.goalId ? 'GOAL' : 'RUNNING_FITNESS',
        }
      : reconcileWizardGoal(
          saved,
          props.goals.find((goal) => goal.id === saved.goalId),
        )
  }
  const [saved, setSaved] = useState<WizardState | undefined>(() => {
    try {
      return readSavedDraft()
    } catch {
      return undefined
    }
  })
  const [startingFresh, setStartingFresh] = useState(false)
  const readError = 'Your saved draft could not be read. Retry loading it before continuing.'
  useEffect(() => {
    if (!saved) notify('error', readError, 'plan-draft-read')
  }, [saved, notify])

  if (saved) return <Wizard {...props} initialState={saved} />
  return (
    <main className={styles.screen}>
      <header>
        <h1>Restore training draft</h1>
      </header>
      <Card className={styles.stack}>
        <p>
          We could not safely restore this browser draft. Download a copy to recover your work,
          retry loading it, or choose to start fresh.
        </p>
        <div className={styles.actions}>
          <Button
            onClick={() => {
              try {
                setSaved(readSavedDraft())
              } catch {
                notify('error', readError, 'plan-draft-read')
              }
            }}
          >
            Retry loading draft
          </Button>
          <BackLink href="/plans">Back to Plans</BackLink>
          <Button
            variant="secondary"
            onClick={() => {
              try {
                const keys = [
                  ...(props.resume
                    ? [
                        wizardDraftStorageKey(
                          props.ownerId,
                          props.resume.setup.draftId,
                          props.resume.setup.version,
                        ),
                      ]
                    : []),
                  wizardStorageKey(props.ownerId, props.refresh?.id),
                  ...(props.initialGoalId
                    ? [wizardGoalStorageKey(props.ownerId, props.initialGoalId)]
                    : []),
                ]
                const json = JSON.stringify(
                  keys.map((key) => ({ key, value: window.localStorage.getItem(key) })),
                  null,
                  2,
                )
                const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
                const link = document.createElement('a')
                link.href = url
                link.download = 'training-draft-recovery.json'
                link.click()
                setTimeout(() => URL.revokeObjectURL(url), 1000)
              } catch {
                notify('error', readError, 'plan-draft-read')
              }
            }}
          >
            Download browser draft
          </Button>
          <Button variant="secondary" onClick={() => setStartingFresh(true)}>
            Start a fresh draft
          </Button>
        </div>
      </Card>
      {startingFresh && (
        <ConfirmDialog
          open
          title="Replace this browser draft?"
          description="Download a copy first if you need it. Starting fresh replaces the browser copy. Saved server drafts and approved plans are preserved."
          confirmText="Start fresh"
          onClose={() => setStartingFresh(false)}
          onConfirm={() => {
            setSaved({
              ...emptyWizard,
              goalId: props.resume?.goalId ?? props.refresh?.goalId ?? props.initialGoalId ?? '',
              purpose: props.resume
                ? props.resume.goalId
                  ? 'GOAL'
                  : 'RUNNING_FITNESS'
                : props.refresh
                  ? props.refresh.goalId
                    ? 'GOAL'
                    : 'RUNNING_FITNESS'
                  : (props.initialPurpose ?? (props.initialGoalId ? 'GOAL' : undefined)),
              ...(props.resume ? { setup: props.resume.setup } : {}),
            })
            setStartingFresh(false)
          }}
        />
      )}
    </main>
  )
}

function Wizard({
  ownerId,
  goals: initialGoals,
  onOpen,
  onExport,
  onValidateExport,
  onSchedule,
  onPreview,
  onApprove,
  onRecover,
  onCreateGoal,
  onStartAssessment,
  refresh,
  initialGoalId,
  initialPurpose,
  initialState,
  feasibilityContext,
  assessmentAlreadyRecorded = false,
  assessmentWasSkipped = false,
  assessmentPending = false,
  assessmentStates,
  returningFromAssessment = false,
  approvedPlans = [],
  resume,
}: PlanWizardProps & { initialState: WizardState }) {
  const locale = useBrowserLocale()
  const router = useRouter()
  const notify = useToast()
  const reportError = useCallback(
    (message: string) => {
      notify('error', message, 'plan-creation-error')
    },
    [notify],
  )
  const [state, setState] = useState(initialState)
  const key =
    resume && state.setup
      ? wizardDraftStorageKey(ownerId, state.setup.draftId, state.setup.version)
      : wizardStorageKey(ownerId, refresh?.id)
  const [goals, setGoals] = useState(initialGoals)
  const [choosingGoal, setChoosingGoal] = useState(false)
  const [savedDraft, setSavedDraft] = useState<WizardState>()
  const focusGoalAfterChange = useRef(false)
  const [creatingGoal, setCreatingGoal] = useState(false)
  const [operationPending, setPending] = useState(false)
  const [restoringReview, setRestoringReview] = useState(
    () =>
      initialState.step === 3 &&
      Boolean(initialState.exportState?.result && initialState.text.trim()),
  )
  const [exportPending, setExportPending] = useState(false)
  const [readingFile, setReadingFile] = useState(false)
  const [responseFileName, setResponseFileName] = useState<string>()
  const pending = operationPending || exportPending || readingFile
  const [openCount, setOpenCount] = useState(0)
  const [pendingGoal, setPendingGoal] = useState<WizardState>()
  const busy = useRef(false)
  const reviewGeneration = useRef(0)
  const [storageFailed, setStorageFailed] = useState(false)
  const [validation, setValidation] = useState<PlanImportResult>()
  const [reviewedResponse, setReviewedResponse] = useState<ReviewedResponse>()
  const savedApproval = useRef(false)
  const restoredValidationKey = useRef<string | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  const goal = goals.find((g) => g.id === state.goalId)
  const fitness = state.purpose === 'RUNNING_FITNESS'
  const existingPlan = !refresh && approvedPlans.find((plan) => plan.goalId === goal?.id)
  const [newPlanGoal, setNewPlanGoal] = useState<string>()
  const [assessmentErrorGoal, setAssessmentErrorGoal] = useState<string>()
  const automaticAssessments = useRef(new Set<string>())
  const needsPlanChoice = Boolean(
    existingPlan &&
    newPlanGoal !== goal?.id &&
    !(resume && state.setup?.draftId === resume.setup.draftId),
  )
  const assessment =
    goal && feasibilityContext
      ? evaluateGoalFeasibility(goal, {
          ...feasibilityContext,
          background: state.exportState?.background.experience ?? feasibilityContext.background,
          constraints: state.exportState?.constraints ?? state.setup?.constraints,
        })
      : fitness && feasibilityContext
        ? evaluateRunningFitnessReadiness(feasibilityContext)
        : undefined
  const assessmentKnownForGoal = goal?.id === initialGoalId
  const assessmentState = assessmentStates?.find(
    (item) => item.goalId === (fitness ? null : goal?.id),
  )
  const assessmentRecordedForGoal =
    assessmentState?.recorded ?? (assessmentKnownForGoal && assessmentAlreadyRecorded)
  const assessmentPendingForGoal =
    assessmentState?.pending ?? (assessmentKnownForGoal && assessmentPending)
  const assessmentSkippedForGoal =
    assessmentState?.skipped ?? (assessmentKnownForGoal && assessmentWasSkipped)
  const offerAssessment = Boolean(
    (goal || fitness) &&
    !refresh &&
    (!existingPlan || newPlanGoal === goal?.id) &&
    !assessmentRecordedForGoal &&
    !assessmentSkippedForGoal &&
    (assessmentPendingForGoal || assessment?.assessmentRecommendation === 'optional_easy_session'),
  )
  const goalDistance = goal?.distanceMeters
    ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
        goal.distanceMeters / (state.setup?.measurementSystem === 'IMPERIAL' ? 1609.344 : 1000),
      )} ${state.setup?.measurementSystem === 'IMPERIAL' ? 'mi' : 'km'}`
    : null
  const locallySaved = savedDraft === state && !storageFailed
  const artifact = state.exportState?.result
  const calibration = useMemo(() => {
    try {
      return planCalibrationContextSchema.safeParse(
        JSON.parse(artifact?.json ?? '{}').request?.trainingContext?.planCalibration,
      ).data
    } catch {
      return undefined
    }
  }, [artifact])
  const reviewMatches =
    !!reviewedResponse &&
    reviewedResponse.text === state.text &&
    reviewedResponse.goalId === (fitness ? null : state.goalId) &&
    reviewedResponse.draftId === state.setup?.draftId &&
    reviewedResponse.requestId === artifact?.requestId

  useEffect(() => {
    if (savedApproval.current) return
    try {
      if (state.setup && window.localStorage.getItem(deletedDraftKey(ownerId, state.setup.draftId)))
        throw new Error('Draft deleted')
      window.localStorage.setItem(key, JSON.stringify(state))
      if (state.setup)
        window.localStorage.setItem(
          wizardDraftStorageKey(ownerId, state.setup.draftId, state.setup.version),
          JSON.stringify(state),
        )
      if (!resume && !refresh && state.setup && state.goalId)
        window.localStorage.setItem(
          wizardGoalStorageKey(ownerId, state.goalId),
          JSON.stringify(state),
        )
      queueMicrotask(() => {
        setSavedDraft(state)
        setStorageFailed(false)
      })
    } catch {
      queueMicrotask(() => {
        setStorageFailed(true)
        setSavedDraft(undefined)
      })
    }
  }, [state, key, ownerId, refresh, resume])
  useEffect(() => {
    if (storageFailed) {
      notify(
        'warning',
        'Browser storage is unavailable or full. Keep this tab open or copy your response before leaving. Saved server constraints and approved plans are preserved.',
        'plan-draft-storage',
      )
    }
  }, [storageFailed, notify])
  useEffect(() => {
    heading.current?.focus()
  }, [state.step])
  useEffect(() => {
    if (!choosingGoal && focusGoalAfterChange.current) {
      document.getElementById('wizard-change-goal')?.focus()
      focusGoalAfterChange.current = false
    }
  }, [choosingGoal, state.goalId])

  const invalidate = useCallback((reason?: 'export-inputs') => {
    reviewGeneration.current++
    restoredValidationKey.current = undefined
    setRestoringReview(false)
    setValidation(undefined)
    setReviewedResponse(undefined)
    if (reason === 'export-inputs') {
      setResponseFileName(undefined)
      setState((previous) => ({ ...previous, text: '' }))
    }
  }, [])
  const saveExportState = useCallback((exportState: ExportFormState) => {
    setState((previous) => ({ ...previous, exportState }))
  }, [])

  async function open(input: { goalId: string | null }) {
    const result = await onOpen({
      ...input,
      ...(newPlanGoal === input.goalId ? { createNewPlan: true } : {}),
      browserTimezone: resolveAthleteTimezone(
        null,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      ),
    })
    if (result.success) {
      invalidate()
      setState((previous) => ({
        ...previous,
        setup: result.value,
        exportState: previous.exportState
          ? {
              ...previous.exportState,
              result: undefined,
              preparedRequest: undefined,
              constraints: result.value.constraints,
            }
          : undefined,
        step: 1,
      }))
      setOpenCount((previous) => previous + 1)
    }
    return result
  }
  async function start() {
    if ((!goal && !fitness) || busy.current) return
    busy.current = true
    setPending(true)
    try {
      const result = await open({ goalId: goal?.id ?? null })
      if (!result.success) reportError(result.error)
    } catch {
      reportError('The draft could not be opened. Please try again.')
    } finally {
      busy.current = false
      setPending(false)
    }
  }
  const beginAssessment = useCallback(
    async (automatic = false) => {
      if ((!goal && !fitness) || busy.current) return
      const draftId = fitness || state.goalId === goal?.id ? state.setup?.draftId : undefined
      const suffix = draftId ? `?draftId=${encodeURIComponent(draftId)}` : ''
      const destination = assessmentState?.assessmentId
        ? `/training/assessment/${assessmentState.assessmentId}${suffix}`
        : goal
          ? `/goals/${goal.id}/assessment${suffix}`
          : '/plans'
      if (assessmentPendingForGoal && !draftId) {
        if (automatic) router.replace(destination)
        else router.push(destination)
        return
      }
      if (!onStartAssessment) return
      busy.current = true
      setPending(true)
      try {
        const result = await onStartAssessment({
          goalId: goal?.id ?? null,
          ...(draftId ? { draftId } : {}),
          ...(goal && newPlanGoal === goal.id ? { createNewPlan: true } : {}),
          ...(!automatic ? { restartSkipped: true } : {}),
        })
        if (result.success) {
          if (result.value && 'skipped' in result.value) {
            router.refresh()
            return
          }
          const next =
            result.value && 'assessmentId' in result.value
              ? `/training/assessment/${result.value.assessmentId}${suffix}`
              : destination
          if (automatic) router.replace(next)
          else router.push(next)
        } else {
          setAssessmentErrorGoal(goal?.id ?? 'RUNNING_FITNESS')
          reportError(result.error)
        }
      } catch {
        setAssessmentErrorGoal(goal?.id ?? 'RUNNING_FITNESS')
        reportError('The assessment could not be started. Please try again.')
      } finally {
        busy.current = false
        setPending(false)
      }
    },
    [
      goal,
      fitness,
      state.goalId,
      state.setup?.draftId,
      newPlanGoal,
      assessmentPendingForGoal,
      assessmentState,
      onStartAssessment,
      router,
      reportError,
      setAssessmentErrorGoal,
    ],
  )

  useEffect(() => {
    if (
      (!goal && !fitness) ||
      !offerAssessment ||
      needsPlanChoice ||
      !onStartAssessment ||
      pending ||
      (returningFromAssessment && (fitness ? initialPurpose : goal?.id === initialGoalId)) ||
      automaticAssessments.current.has(goal?.id ?? 'RUNNING_FITNESS')
    )
      return
    automaticAssessments.current.add(goal?.id ?? 'RUNNING_FITNESS')
    void beginAssessment(true)
  }, [
    goal,
    fitness,
    offerAssessment,
    needsPlanChoice,
    onStartAssessment,
    pending,
    returningFromAssessment,
    initialGoalId,
    initialPurpose,
    beginAssessment,
  ])
  function switchGoal(next: WizardState) {
    setResponseFileName(undefined)
    setNewPlanGoal(undefined)
    invalidate()
    setState({ ...next, step: 1 })
    setOpenCount((count) => count + 1)
    setPendingGoal(undefined)
    setChoosingGoal(false)
  }
  function selectGoal(goalId: string) {
    focusGoalAfterChange.current = true
    if (goalId === state.goalId) {
      setChoosingGoal(false)
      return
    }
    let next: WizardState = { ...emptyWizard, goalId, purpose: 'GOAL' }
    const hasCurrentWork = !!(state.goalId && (state.setup || state.exportState || state.text))
    let storage: Storage
    try {
      storage = window.localStorage
      const saved = readWizard(storage, wizardGoalStorageKey(ownerId, goalId))
      if (saved.goalId === goalId && saved.setup)
        next = reconcileWizardGoal(
          saved,
          goals.find((goal) => goal.id === goalId),
        )
    } catch {
      reportError(
        'The saved draft for this goal could not be read. Select the goal again to retry.',
      )
      return
    }
    try {
      if (hasCurrentWork) {
        const currentKey = wizardGoalStorageKey(ownerId, state.goalId)
        const current = JSON.stringify(state)
        if (storage.getItem(currentKey) !== current) storage.setItem(currentKey, current)
      }
    } catch {
      setStorageFailed(true)
      if (hasCurrentWork) {
        setPendingGoal(next)
        return
      }
    }
    switchGoal(next)
  }
  function finishApproval(approval: Approval) {
    savedApproval.current = true
    try {
      removeBrowserDrafts(
        window.localStorage,
        ownerId,
        browserDrafts(window.localStorage, ownerId).filter(
          (draft) => draft.draftId === state.setup?.draftId && draft.raw === JSON.stringify(state),
        ),
      )
    } catch {
      /* Approval is already saved on the server. */
    }
    router.replace(
      toastRedirectPath(
        `/training/plan/${encodeURIComponent(approval.planId)}`,
        refresh ? 'training-plan-updated' : 'training-plan-saved',
      ),
    )
  }
  function command(approve = false): ImportCommand | null {
    if (!state.setup || !artifact) return null
    return {
      goalId: fitness ? null : state.goalId,
      draftId: state.setup.draftId,
      requestId: artifact.requestId,
      // Saving acknowledges only the warnings in the current visible review.
      // The server re-evaluates their content-bound IDs before committing.
      acknowledgedWarningIds:
        approve && validation?.valid
          ? summarizeTrainingChecks(validation.preview.warnings).concerns.flatMap((concern) =>
              concern.warnings.map((warning) => warning.id),
            )
          : [],
    }
  }
  async function inspect(approve = false) {
    const input = command(approve)
    if (!input || busy.current || exportPending) return
    if (approve && (!reviewMatches || reviewedResponse?.generation !== reviewGeneration.current)) {
      invalidate()
      reportError('The response or request changed. Validate and review it again before approval.')
      return
    }
    const generation = reviewGeneration.current
    const text = approve && reviewedResponse ? reviewedResponse.text : state.text
    busy.current = true
    setPending(true)
    if (!approve) {
      setReviewedResponse(undefined)
    }
    try {
      if (!approve && state.step === 3) {
        const recovered = await onRecover(
          { goalId: input.goalId, draftId: input.draftId, requestId: input.requestId },
          text,
        )
        if (recovered.success) {
          if (recovered.value && (!refresh || recovered.value.planId === refresh.id)) {
            finishApproval(recovered.value)
            return
          }
          if (needsPlanChoice) {
            setState((previous) => ({ ...previous, step: 1 }))
            return
          }
        }
      }
      if (approve) {
        const result =
          !refresh && state.planName?.trim()
            ? await onApprove({ ...input, approve: true }, text, state.planName.trim())
            : await onApprove({ ...input, approve: true }, text)
        if (!result.success) {
          reportError(result.error)
          return
        }
        if (!result.value.approved) {
          setValidation(result.value.validation)
          reportError(
            'Save could not be confirmed. Check Plans if an earlier attempt was interrupted, or review the errors or warnings below and try again.',
          )
          return
        }
        finishApproval(result.value)
      } else {
        const result = await onPreview(input, text)
        if (generation !== reviewGeneration.current) return
        if (!result.success) {
          reportError(result.error)
          return
        }
        setValidation(result.value)
        setReviewedResponse(
          result.value.valid
            ? {
                goalId: input.goalId,
                draftId: input.draftId,
                requestId: input.requestId,
                text,
                generation,
              }
            : undefined,
        )
        if (result.value.valid) setState((previous) => ({ ...previous, step: 3 }))
      }
    } catch {
      reportError(
        'The request could not be confirmed. Your draft is preserved. If saving was interrupted, check Plans before trying again.',
      )
    } finally {
      setRestoringReview(false)
      if (!savedApproval.current) {
        busy.current = false
        setPending(false)
      }
    }
  }
  const inspectRestoredResponse = useEffectEvent(() => {
    void inspect()
  })
  useEffect(() => {
    if (
      state.step !== 3 ||
      validation ||
      pending ||
      !artifact ||
      !state.setup ||
      !state.text.trim()
    )
      return
    const key = `${state.setup.draftId}:${artifact.requestId}:${state.text}`
    if (restoredValidationKey.current === key) return
    restoredValidationKey.current = key
    setRestoringReview(true)
    inspectRestoredResponse()
  }, [artifact, pending, state.setup, state.step, state.text, validation])
  async function readFile(file: File | undefined) {
    if (!file || busy.current || exportPending) return false
    if (file.size > EXCHANGE_LIMITS.responseBytes) {
      reportError(
        `Choose a JSON response no larger than ${EXCHANGE_LIMITS.responseBytes / 1024} KB.`,
      )
      return false
    }
    busy.current = true
    setReadingFile(true)
    invalidate()
    const generation = reviewGeneration.current
    try {
      const text = await file.text()
      if (generation !== reviewGeneration.current) return false
      if (new TextEncoder().encode(text).byteLength > EXCHANGE_LIMITS.responseBytes)
        throw new Error()
      setState((previous) => ({ ...previous, text }))
      setResponseFileName(file.name)
      return true
    } catch {
      if (generation === reviewGeneration.current)
        reportError('The file could not be read. Choose a JSON file and try again.')
      return false
    } finally {
      busy.current = false
      setReadingFile(false)
    }
  }

  if (restoringReview) {
    return <PlanWizardSkeleton />
  }

  const expiredWindow =
    validation && !validation.valid
      ? validation.errors.find(
          (issue) => issue.code === 'stale_request' && issue.path[0] === 'allowedDetailWindow',
        )
      : undefined
  function returnToPlanSetup() {
    invalidate()
    setState((previous) => ({ ...previous, step: 1 }))
  }

  return (
    <main className={styles.screen}>
      <div className={styles.topbar}>
        <BackLink href="/plans" disabled={pending}>
          Back to Plans
        </BackLink>
        <span className={styles.saveStatus} role="status">
          {locallySaved && <Check size={16} strokeWidth={2} aria-hidden="true" />}
          {storageFailed
            ? 'Draft not saved'
            : locallySaved
              ? 'Draft saved locally'
              : 'Saving draft…'}
        </span>
      </div>
      <header>
        <h1>
          {refresh?.paused
            ? 'Resume training plan'
            : refresh
              ? 'Update training plan'
              : 'Create training plan'}
        </h1>
        <p>
          {state.step === 1
            ? refresh?.paused
              ? 'Choose your training days and generate a new schedule to resume this plan.'
              : refresh
                ? 'Update the next weeks from saved training context while preserving completed workouts and old versions.'
                : 'Choose your training focus and schedule to prepare a plan.'
            : 'Your draft is saved in this browser as you work.'}
        </p>
      </header>
      {resume?.recoveryJson && (
        <Card className={styles.stack}>
          <p>
            Saved generated content is preserved. Download a copy before changing the schedule or
            preparing a fresh request.
          </p>
          <DraftRecovery id={resume.setup.draftId} json={resume.recoveryJson} />
        </Card>
      )}
      <ol className={styles.steps} aria-label="Plan creation steps">
        {(
          [refresh ? 'Plan & window' : 'Focus & schedule', 'ChatGPT', 'Review & save'] as const
        ).map((label, index) => (
          <li
            key={label}
            aria-current={state.step === index + 1 ? 'step' : undefined}
            data-complete={index + 1 < state.step || undefined}
          >
            {index + 1}. {label}
          </li>
        ))}
      </ol>
      <h2
        ref={heading}
        tabIndex={-1}
        className={state.step === 1 ? styles.visuallyHidden : undefined}
      >
        Step {state.step}:{' '}
        {
          [
            refresh ? 'Approved plan & window' : 'Training focus & schedule',
            'Export / Chat / Import',
            'Review & save',
          ][state.step - 1]
        }
      </h2>
      {state.step === 1 && !refresh && !fitness && !goal && !state.purpose && (
        <PlanPurposeChoice onChoose={(purpose) => setState({ ...emptyWizard, purpose })} />
      )}
      {state.step === 1 && fitness && !refresh && (
        <Card className={styles.stack}>
          <SectionHeading icon={Flag} title="Improve running fitness" iconVariant="plain" />
          <p>Build your running fitness without a specific distance or finish date.</p>
          {!state.setup && (
            <div className={styles.actions}>
              {offerAssessment ? (
                <Button onClick={() => void beginAssessment()} loading={pending}>
                  {assessmentPendingForGoal ? 'Continue assessment' : 'Start with assessment'}
                </Button>
              ) : (
                <Button onClick={() => void start()} loading={pending}>
                  Set training schedule
                </Button>
              )}
            </div>
          )}
          {state.setup && offerAssessment && (
            <Button variant="secondary" onClick={() => void beginAssessment()} loading={pending}>
              Continue assessment
            </Button>
          )}
        </Card>
      )}
      {state.step === 1 && !fitness && (goal || state.purpose === 'GOAL') && (
        <Card className={styles.stack}>
          <div className={styles.cardHeading}>
            <SectionHeading icon={Flag} title="Training goal" iconVariant="plain" />
            {goal && (
              <Button
                id="wizard-change-goal"
                variant="secondary"
                className={styles.textAction}
                disabled={pending}
                aria-expanded={choosingGoal}
                aria-controls="goal-selection"
                onClick={() => {
                  focusGoalAfterChange.current = choosingGoal
                  setChoosingGoal((current) => !current)
                }}
              >
                {choosingGoal ? 'Keep current goal' : 'Change goal'}
              </Button>
            )}
          </div>
          {refresh && (
            <>
              <p>Version {refresh.revisionNumber} · Garmin Sync now is separate and manual.</p>
              <div className={styles.actions}>
                <ButtonLink
                  href={`/training/plan/${refresh.id}`}
                  variant="secondary"
                  disabled={pending}
                >
                  View plan
                </ButtonLink>
                <ButtonLink href="/plans" variant="secondary" disabled={pending}>
                  Choose another plan
                </ButtonLink>
              </div>
            </>
          )}
          {!refresh && (
            <>
              <div id="goal-selection" hidden={!!goal && !choosingGoal}>
                <Select
                  id="wizard-goal"
                  label="Training goal"
                  value={goal?.id ?? ''}
                  disabled={pending}
                  options={[
                    { value: '', label: 'Choose a goal' },
                    ...goals.map((g) => ({ value: g.id, label: g.name })),
                  ]}
                  onChange={selectGoal}
                />
              </div>
            </>
          )}
          {goal && (
            <>
              {!choosingGoal && (
                <div
                  className={styles.selectedGoal}
                  role="group"
                  aria-label="Selected training goal"
                >
                  <div>
                    <h3>{goal.name}</h3>
                    <p>
                      {goalDistance && <>{goalDistance} · </>}
                      Open-ended goal
                    </p>
                  </div>
                  <CircleCheck size={20} strokeWidth={2} aria-hidden="true" />
                </div>
              )}
              {needsPlanChoice && existingPlan && (
                <div className={styles.stack}>
                  <p>This goal already has an approved plan. View it or update its next weeks.</p>
                  <div className={styles.actions}>
                    <ButtonLink href={`/training/plan/${existingPlan.id}`}>View plan</ButtonLink>
                    <ButtonLink
                      href={`/training/plan/refresh?planId=${existingPlan.id}`}
                      variant="secondary"
                    >
                      Update plan
                    </ButtonLink>
                    <Button variant="secondary" onClick={() => setNewPlanGoal(goal.id)}>
                      Create another plan for this goal
                    </Button>
                  </div>
                </div>
              )}
              {state.setup && !needsPlanChoice && offerAssessment && (
                <div className={styles.actions}>
                  <Button
                    onClick={() => void beginAssessment()}
                    variant="secondary"
                    loading={pending}
                  >
                    {assessmentPendingForGoal ? 'Continue assessment' : 'Start with assessment'}
                  </Button>
                </div>
              )}
              {assessmentErrorGoal === goal.id && (
                <ButtonLink
                  href={
                    assessmentState?.assessmentId
                      ? `/training/assessment/${assessmentState.assessmentId}`
                      : `/goals/${goal.id}/assessment`
                  }
                  variant="secondary"
                >
                  Open assessment
                </ButtonLink>
              )}
              {!state.setup && !needsPlanChoice && (
                <div className={styles.actions}>
                  {offerAssessment && (
                    <Button onClick={() => void beginAssessment()} loading={pending}>
                      {assessmentPendingForGoal ? 'Continue assessment' : 'Start with assessment'}
                    </Button>
                  )}
                  {!offerAssessment && (
                    <Button onClick={() => void start()} loading={pending}>
                      Set training schedule
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
          {!refresh && (!goal || choosingGoal) && (
            <div className={styles.actions}>
              <Button
                variant="secondary"
                className={styles.textAction}
                onClick={() => setCreatingGoal(true)}
                disabled={pending}
              >
                <Plus size={16} strokeWidth={2} aria-hidden="true" />
                Create a new goal
              </Button>
            </div>
          )}
        </Card>
      )}
      {state.step === 1 && refresh && !state.setup && !needsPlanChoice && (
        <div className={styles.actions}>
          <Button onClick={() => void start()} loading={pending}>
            Choose next weeks
          </Button>
        </div>
      )}
      {pendingGoal && (
        <ConfirmDialog
          open
          title="Switch goals without saving?"
          description="This browser could not save your current draft. Switching goals will replace the work currently shown."
          confirmText="Switch goals"
          onClose={() => setPendingGoal(undefined)}
          onConfirm={() => {
            if (pendingGoal) switchGoal(pendingGoal)
          }}
        />
      )}
      {offerAssessment && !needsPlanChoice && state.step !== 1 && (
        <Card className={styles.stack}>
          <h3>Complete your assessment first</h3>
          <p>Your saved draft and response will be here when you return.</p>
          <div className={styles.actions}>
            <Button onClick={() => void beginAssessment()} loading={pending}>
              {assessmentPendingForGoal ? 'Continue assessment' : 'Start assessment'}
            </Button>
          </div>
        </Card>
      )}
      {creatingGoal && (
        <GoalForm
          feasibilityContext={
            feasibilityContext
              ? {
                  ...feasibilityContext,
                  background:
                    state.exportState?.background.experience ?? feasibilityContext.background,
                }
              : undefined
          }
          onClose={() => setCreatingGoal(false)}
          onSave={async (fields) => {
            const created = await onCreateGoal(fields)
            setGoals((previous) => [created, ...previous])
            selectGoal(created.id)
          }}
        />
      )}
      {state.setup && (goal || fitness) && !needsPlanChoice && !offerAssessment && (
        <div className={styles.exchangeLayout} hidden={state.step === 3}>
          {state.step === 2 && (
            <Card className={styles.stack}>
              <h3>Plan with ChatGPT</h3>
              <ol className={styles.exchangeSteps}>
                <li>Copy your request with your available running history.</li>
                <li>Paste it into ChatGPT. You can attach Download JSON instead.</li>
                <li>Upload the returned training-plan.json to review your plan.</li>
              </ol>
            </Card>
          )}
          <PlanExportScreen
            allowEventDate={goal?.type === 'COMPLETION' || goal?.type === 'PERFORMANCE'}
            legacyTargetDate={goal?.legacyTargetDate}
            blocked={assessment?.status === 'blocked'}
            key={`${state.setup.draftId}:${state.setup.version}:${openCount}`}
            goalId={goal?.id ?? null}
            goalName={goal?.name ?? 'Running fitness'}
            initialSetup={state.setup}
            initialState={state.exportState}
            stage={state.step === 1 ? 'constraints' : 'exchange'}
            formId="wizard-training-setup"
            onOpen={open}
            onPreview={onExport}
            onValidate={onValidateExport}
            onSchedule={onSchedule}
            onStateChange={saveExportState}
            onPendingChange={setExportPending}
            onInvalidate={invalidate}
            onContinue={(setup) => setState((previous) => ({ ...previous, setup, step: 2 }))}
          />
        </div>
      )}
      {assessment && (state.step !== 3 || assessment.status === 'blocked') && (
        <>
          <GoalFeasibilityFeedback
            assessment={assessment}
            assessmentRecorded={Boolean(assessmentRecordedForGoal)}
            recentActivity={Boolean(
              feasibilityContext &&
              !offerAssessment &&
              hasRecentRecordedActivity(feasibilityContext),
            )}
          />
          {assessment.status === 'blocked' && (
            <div className={styles.actions}>
              <ButtonLink href={`/goals/${goal!.id}/edit`} variant="secondary">
                Revise goal
              </ButtonLink>
              {refresh ? (
                <ButtonLink href="/training/plan/new" variant="secondary" disabled={pending}>
                  Create a starter plan
                </ButtonLink>
              ) : (
                <Button onClick={() => setCreatingGoal(true)} variant="secondary">
                  Create a starter goal
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {state.step === 2 && !offerAssessment && (
        <Card className={styles.stack}>
          <h3>Import the ChatGPT response</h3>
          <p>
            Upload training-plan.json from ChatGPT, then continue to validate and review your plan.
          </p>
          <FormField
            id="plan-response-file"
            label="Response JSON file"
            type="file"
            accept=".json,application/json"
            hint={
              responseFileName
                ? `Selected file: ${responseFileName}`
                : state.text.trim()
                  ? 'Saved response ready to review.'
                  : 'Choose a JSON file to continue.'
            }
            disabled={pending || !artifact}
            onClick={(event) => {
              event.currentTarget.value = ''
            }}
            onChange={(event) => {
              const input = event.currentTarget
              void readFile(input.files?.[0]).then((loaded) => {
                if (!loaded) input.value = ''
              })
            }}
          />
        </Card>
      )}
      {expiredWindow && !offerAssessment && (
        <Card className={styles.stack}>
          <h3>Start date has passed</h3>
          <p role="alert">{expiredWindow.message}</p>
          <div className={styles.actions}>
            <Button variant="secondary" onClick={returnToPlanSetup}>
              Return to plan setup
            </Button>
          </div>
        </Card>
      )}
      {validation && !validation.valid && !expiredWindow && !offerAssessment && (
        <Card className={styles.stack}>
          <h3>Response needs changes</h3>
          <div className={styles.errorActions}>
            {validation.errors.some((issue) => issue.code === 'goal_feasibility') &&
              (goal ? (
                <ButtonLink href={`/goals/${goal.id}/edit`} variant="secondary">
                  Revise goal
                </ButtonLink>
              ) : fitness ? (
                <Button
                  variant="secondary"
                  onClick={() => setState((previous) => ({ ...previous, step: 1 }))}
                >
                  Review training schedule
                </Button>
              ) : null)}
            {validation.errors.some((issue) => issue.code === 'assessment_pending') && (
              <ButtonLink
                href={
                  assessmentState?.assessmentId
                    ? `/training/assessment/${assessmentState.assessmentId}`
                    : '/plans'
                }
                variant="secondary"
              >
                Return to assessment
              </ButtonLink>
            )}
            {validation.errors.some((issue) => issue.code === 'stale_request') && (
              <Button variant="secondary" onClick={returnToPlanSetup}>
                Return to plan setup
              </Button>
            )}
          </div>
          <ul>
            {validation.errors.map((issue, index) => (
              <li key={index}>
                <strong>
                  {issue.path.join('.') || 'response'}: {issue.message}
                </strong>
                {issue.expected !== issue.message && <p>{issue.expected}</p>}
              </li>
            ))}
          </ul>
          {validation.repairPrompt ? (
            <>
              <p>
                Copy this repair prompt into the same ChatGPT conversation, then upload the
                corrected JSON file and validate it again.
              </p>
              <label htmlFor="repair-prompt">Repair prompt</label>
              <textarea
                id="repair-prompt"
                className="field"
                readOnly
                rows={8}
                value={validation.repairPrompt}
              />
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(validation.repairPrompt!)
                  } catch {
                    reportError('Select and copy the repair prompt manually.')
                  }
                }}
              >
                Copy repair prompt
              </Button>
            </>
          ) : (
            <p>
              {validation.errors.some((issue) => issue.code === 'assessment_pending')
                ? 'Record the assessment result, then retry. Your response remains saved in this browser.'
                : validation.errors.some((issue) => issue.code === 'goal_feasibility')
                  ? fitness
                    ? 'Review your training schedule, then export a fresh request. Your approved history remains preserved.'
                    : 'Revise the target or choose a staged starter goal, then export a fresh request. Your approved history remains preserved.'
                  : 'Use the specific message above. If a new request is required, return to the plan setup and export it again. Your current response and approved plans remain preserved.'}
            </p>
          )}
        </Card>
      )}
      {state.step === 3 && !offerAssessment && (
        <>
          {!refresh && (
            <Card className={styles.stack}>
              <FormField
                id="wizard-plan-name"
                label="Plan name"
                optional
                maxLength={160}
                value={state.planName ?? ''}
                placeholder={goal?.name ?? 'Running fitness'}
                hint="Leave blank to use the default name. You can rename it later."
                disabled={pending}
                onChange={(event) =>
                  setState((previous) => ({ ...previous, planName: event.target.value }))
                }
              />
            </Card>
          )}
          {calibration && (
            <Card className={styles.stack}>
              <h2>Assessment-based plan refinement</h2>
              <p>
                {calibration.confidence === 'low'
                  ? 'Low confidence: one easy result supports only conservative adjustments, not faster targets or a workload jump.'
                  : 'Moderate confidence: several matched workouts support a review of near-term workload.'}{' '}
                Review the before and proposed sessions below. Saving keeps this goal and plan and
                creates a new immutable version. Publishing stays separate.
              </p>
            </Card>
          )}
          {validation?.valid ? (
            <PlanReview
              preview={validation.preview}
              timezone={state.setup?.constraints.timezone ?? 'UTC'}
              goalName={
                (!refresh && state.planName?.trim()) ||
                goal?.name ||
                (fitness ? 'Running fitness' : undefined)
              }
              ongoing={fitness}
              measurementSystem={state.setup?.measurementSystem}
              goalAssessment={assessment}
              eventDate={state.setup?.constraints.eventDate}
            />
          ) : !validation ? (
            <Card>
              <Button onClick={() => void inspect()} loading={pending}>
                Revalidate saved response
              </Button>
            </Card>
          ) : null}
          {validation?.valid && (
            <Card className={styles.stack}>
              <p id="plan-save-advisory">
                AI-generated plans may contain mistakes. Check that the workouts suit your current
                ability before saving.
              </p>
            </Card>
          )}
        </>
      )}
      {state.step < 3 &&
        state.setup &&
        (goal || fitness) &&
        !needsPlanChoice &&
        !offerAssessment && (
          <footer className={styles.setupFooter}>
            <span>Step {state.step} of 3</span>
            <div className={styles.actions}>
              {state.step === 2 && (
                <BackButton
                  className={styles.backAction}
                  disabled={pending}
                  onClick={() => {
                    setState((previous) => ({ ...previous, step: 1 }))
                  }}
                >
                  Back to Goal &amp; Schedule
                </BackButton>
              )}
              {state.step === 1 && (
                <ButtonLink href="/plans" variant="secondary" disabled={pending || !locallySaved}>
                  Save &amp; exit
                </ButtonLink>
              )}
              <Button
                type={state.step === 1 ? 'submit' : 'button'}
                form={state.step === 1 ? 'wizard-training-setup' : undefined}
                className={styles.continueAction}
                loading={state.step === 1 ? pending : operationPending || readingFile}
                disabled={
                  pending ||
                  assessment?.status === 'blocked' ||
                  (state.step === 2 && (!artifact || !state.text.trim()))
                }
                onClick={state.step === 2 ? () => void inspect() : undefined}
              >
                Continue
                <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
              </Button>
            </div>
          </footer>
        )}
      {state.step === 3 && !offerAssessment && (
        <footer className={styles.setupFooter}>
          <span>Step 3 of 3</span>
          <div className={styles.actions}>
            <BackButton
              className={styles.backAction}
              disabled={pending}
              onClick={() =>
                setState((previous) => ({ ...previous, step: needsPlanChoice ? 1 : 2 }))
              }
            >
              {needsPlanChoice ? 'Back to Goal & Schedule' : 'Back to ChatGPT'}
            </BackButton>
            {validation?.valid && (
              <Button
                aria-describedby="plan-save-advisory"
                loading={pending}
                disabled={
                  pending ||
                  assessment?.status === 'blocked' ||
                  !reviewMatches ||
                  validation.preview.response.mode !== (refresh ? 'refresh' : 'initial') ||
                  (refresh && !validation.preview.refresh)
                }
                onClick={() => void inspect(true)}
              >
                {refresh?.paused
                  ? 'Save and resume'
                  : refresh
                    ? 'Save updated plan'
                    : 'Save training plan'}
              </Button>
            )}
          </div>
        </footer>
      )}
    </main>
  )
}
