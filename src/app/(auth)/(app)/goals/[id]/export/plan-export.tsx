'use client'

import { Skeleton, SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'

import { useEffect, useRef, useState } from 'react'
import { CalendarDays, Copy, Download, FileJson, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { DateField } from '@/components/ui/DateField'
import { Dialog } from '@/components/ui/Dialog'
import { FormField } from '@/components/ui/FormField'
import { InfoTooltip } from '@/components/ui/InfoTooltip'
import { Select } from '@/components/ui/Select'
import { useToast } from '@/components/ui/Toast'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { planConstraintsSchema, resolveAthleteTimezone } from '@/lib/plan-constraints'
import { localDateSchema } from '@/lib/goals'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import { formatLocalDate } from '@/lib/local-date-format'
import {
  defaultExportConsent,
  type ExportArtifact,
  type ExportBackground,
  type ExportConsent,
  type ExportSetup,
  type ExportSelection,
} from '@/lib/plan-export'
import styles from './plan-export.module.scss'
import { normalizeExportFormState, type ExportFormState } from './plan-export-state'
import { WeekdayPicker } from './weekday-picker'
import { usePlanToday } from './use-plan-today'
import type { RunningBackground } from '@/lib/goal-feasibility'

type Result<T> =
  { success: true; value: T } | { success: false; error: string; recovery?: 'schedule' }
type Props = {
  allowEventDate?: boolean
  legacyTargetDate?: string | null
  blocked?: boolean
  goalId: string
  goalName: string
  initialSetup?: ExportSetup
  stage?: 'all' | 'constraints' | 'exchange'
  formId?: string
  preserveConstraints?: boolean
  initialState?: ExportFormState
  onStateChange?: (state: ExportFormState) => void
  onPendingChange?: (pending: boolean) => void
  onContinue?: (setup: ExportSetup) => void
  onInvalidate?: () => void
  onOpen: (input: {
    goalId: string
    browserTimezone?: string
    createNewPlan?: boolean
  }) => Promise<Result<ExportSetup>>
  onPreview: (input: ExportSelection) => Promise<Result<ExportArtifact>>
  onValidate?: (input: {
    requestId: string
    sourceRevision: string
  }) => Promise<Result<ExportArtifact | null>>
  onSchedule: (input: {
    draftId: string
    expectedVersion: number
    constraints: ExportSetup['constraints']
    runningBackground?: RunningBackground
  }) => Promise<
    Result<{
      version: number
      constraints: ExportSetup['constraints']
      runningBackground?: RunningBackground
    }>
  >
}
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function PlanExportScreen({
  goalId,
  goalName,
  allowEventDate = false,
  legacyTargetDate,
  initialSetup,
  onOpen,
  onPreview,
  onValidate,
  onSchedule,
  stage = 'all',
  formId,
  preserveConstraints = false,
  initialState,
  onStateChange,
  onPendingChange,
  onContinue,
  onInvalidate,
  blocked = false,
}: Props) {
  const locale = useBrowserLocale()
  const notify = useToast()
  function reportError(message: string) {
    notify('error', message, 'plan-creation-error')
  }
  const [restored] = useState(() =>
    initialState ? normalizeExportFormState(initialState) : undefined,
  )
  const [setup, setSetup] = useState(initialSetup)
  const keepConstraints = preserveConstraints || setup?.mode === 'refresh'
  const [constraints, setConstraints] = useState(
    preserveConstraints || initialSetup?.mode === 'refresh'
      ? initialSetup?.constraints
      : (initialState?.constraints ?? initialSetup?.constraints),
  )
  const [planningEvent, setPlanningEvent] = useState(
    Boolean(initialSetup?.constraints.eventDate || initialState?.constraints?.eventDate),
  )
  const timezone = resolveAthleteTimezone(constraints?.timezone, setup?.constraints.timezone)
  const today = usePlanToday(timezone, setup?.today ?? '')
  const [consent, setConsent] = useState<ExportConsent>(
    restored?.consent ?? { ...defaultExportConsent },
  )
  const [feedbackConsentExplicit, setFeedbackConsentExplicit] = useState(
    restored?.feedbackConsentExplicit ?? false,
  )
  const [background, setBackground] = useState<ExportBackground>(
    restored?.background ?? {
      experience: initialSetup?.runningBackground ?? 'unknown',
      firstWorkoutEver: null,
    },
  )
  const [start, setStart] = useState(
    initialState?.start ?? (initialSetup ? laterStart(initialSetup, today) : ''),
  )
  const [length, setLength] = useState<'14' | '21' | '28'>(initialState?.length ?? '28')
  const [result, setResult] = useState<ExportArtifact | undefined>(restored?.result)
  const [preparedRequest, setPreparedRequest] = useState<ExportFormState['preparedRequest']>(
    restored?.result
      ? { consent: restored.consent, artifact: restored.result }
      : restored?.preparedRequest,
  )
  const [formPending, setPending] = useState(false)
  const [sharing, setSharing] = useState<'copy' | 'download' | 'inspect' | null>(null)
  const shareBusy = useRef(false)
  const pending = formPending || sharing !== null
  const [inspecting, setInspecting] = useState(false)
  const [serverError, setServerError] = useState(false)
  const [race] = useState(
    restored?.race ?? { date: '', distance: '', seconds: '', kind: 'race' as const },
  )
  const Container = stage === 'all' ? 'main' : 'section'

  useEffect(() => {
    onStateChange?.({
      constraints,
      consent,
      feedbackConsentExplicit,
      background,
      start,
      length,
      result,
      race,
      // Keep only one copy of the bounded artifact in browser storage.
      preparedRequest: result ? undefined : preparedRequest,
    })
  }, [
    constraints,
    consent,
    feedbackConsentExplicit,
    background,
    start,
    length,
    result,
    race,
    preparedRequest,
    onStateChange,
  ])
  useEffect(() => {
    onPendingChange?.(pending)
  }, [pending, onPendingChange])

  function invalidate() {
    setPreparedRequest(undefined)
    onInvalidate?.()
    setResult(undefined)
    setInspecting(false)
    setServerError(false)
  }
  function changeConsent(next: ExportConsent) {
    onInvalidate?.()
    setConsent(next)
    const prepared = preparedRequest
    const matches =
      prepared &&
      (Object.keys(defaultExportConsent) as (keyof ExportConsent)[]).every(
        (key) => prepared.consent[key] === next[key],
      )
    setResult(matches ? prepared.artifact : undefined)
    setInspecting(false)
    setServerError(false)
  }
  async function open() {
    setPending(true)
    try {
      const response = await onOpen({
        goalId,
        browserTimezone: resolveAthleteTimezone(
          null,
          Intl.DateTimeFormat().resolvedOptions().timeZone,
        ),
      })
      if (!response.success) {
        reportError(response.error)
        return
      }
      setSetup(response.value)
      setConstraints(response.value.constraints)
      setStart(
        laterStart(
          response.value,
          healthLocalDay(new Date().toISOString(), response.value.constraints.timezone),
        ),
      )
      invalidate()
    } catch {
      reportError('The request could not be opened. Please try again.')
    } finally {
      setPending(false)
    }
  }
  async function preview() {
    if (!setup || !constraints) return
    const currentDay = healthLocalDay(new Date().toISOString(), timezone)
    if (stage !== 'exchange') {
      const schedule = planConstraintsSchema.safeParse(constraints)
      if (!schedule.success) {
        const field = schedule.error.issues[0]?.path[0]
        reportError(
          field === 'availableWeekdays'
            ? 'Choose at least as many available training days as sessions per week.'
            : field === 'sessionsPerWeek'
              ? 'Choose between 1 and 7 sessions per week.'
              : field === 'maxSessionMinutes'
                ? 'Enter a session limit between 5 and 1,440 minutes, or leave it blank.'
                : 'Check the optional strategy start date and saved training timezone.',
        )
        return
      }
      if (
        !localDateSchema.safeParse(start).success ||
        start < currentDay ||
        (setup.mode === 'refresh' && start === currentDay)
      ) {
        reportError(
          setup.mode === 'refresh'
            ? 'Choose a training start date from tomorrow onward for this update.'
            : 'Choose today or a later training start date.',
        )
        return
      }
      if (constraints.startDate && start < constraints.startDate) {
        reportError('Workouts cannot start before the overall strategy start date.')
        return
      }
      if (
        constraints.eventDate &&
        addHealthDays(start, Number(length) - 1) > constraints.eventDate
      ) {
        reportError(
          'Choose a start date and workout window that finish on or before your confirmed event date.',
        )
        return
      }
    }
    const constraintsChanged = JSON.stringify(constraints) !== JSON.stringify(setup.constraints)
    const backgroundChanged =
      setup.runningBackground !== undefined && background.experience !== setup.runningBackground
    setPending(true)
    if (stage !== 'constraints' || constraintsChanged || backgroundChanged) invalidate()
    setServerError(false)
    let savingSchedule = false
    try {
      let version = setup.version
      let currentSetup = setup
      if (constraintsChanged || backgroundChanged) {
        savingSchedule = true
        const saved = await onSchedule({
          draftId: setup.draftId,
          expectedVersion: version,
          constraints,
          ...(backgroundChanged ? { runningBackground: background.experience } : {}),
        })
        savingSchedule = false
        if (!saved.success) {
          reportError(saved.error)
          setServerError(true)
          return
        }
        version = saved.value.version
        currentSetup = {
          ...setup,
          version,
          constraints: saved.value.constraints,
          ...(saved.value.runningBackground
            ? { runningBackground: saved.value.runningBackground }
            : {}),
        }
        setSetup(currentSetup)
        setConstraints(saved.value.constraints)
      }
      if (stage === 'constraints') {
        onContinue?.(currentSetup)
        return
      }
      const response = await onPreview({
        draftId: setup.draftId,
        expectedVersion: version,
        allowedDetailWindow: {
          startDate: start,
          endDate: addHealthDays(start, Number(length) - 1),
        },
        consent,
        runningBackground: background.experience,
        ...(consent.athleteReport
          ? {
              background: {
                experience: background.experience,
                firstWorkoutEver: background.firstWorkoutEver,
                ...(consent.limitationsOrFatigue && background.limitationsOrFatigue
                  ? { limitationsOrFatigue: background.limitationsOrFatigue }
                  : {}),
              },
            }
          : {}),
      })
      if (!response.success) {
        reportError(response.error)
        setServerError(response.recovery === 'schedule')
        return
      }
      setPreparedRequest({ consent, artifact: response.value })
      setResult(response.value)
      return response.value
    } catch {
      reportError('The preview could not be prepared. Check the date window and try again.')
      setServerError(savingSchedule)
    } finally {
      setPending(false)
    }
  }
  async function share(action: 'copy' | 'download' | 'inspect') {
    if (blocked || shareBusy.current || formPending) return
    shareBusy.current = true
    setSharing(action)
    const prepared = (async () => {
      if (!result?.sourceRevision || !onValidate) return preview()
      try {
        const checked = await onValidate({
          requestId: result.requestId,
          sourceRevision: result.sourceRevision,
        })
        if (!checked.success) {
          reportError(checked.error)
          return undefined
        }
        if (!checked.value) return preview()
        setResult(checked.value)
        return checked.value
      } catch {
        reportError('The request could not be checked. Please try again.')
        return undefined
      }
    })()
    try {
      if (action === 'copy') {
        // Start clipboard access in the click event. Promise-backed ClipboardItem
        // keeps user activation in browsers that require it while the request saves.
        if (
          typeof ClipboardItem === 'function' &&
          typeof navigator.clipboard?.write === 'function'
        ) {
          const text = prepared.then((artifact) => {
            if (!artifact) throw new Error('Request unavailable')
            return new Blob([artifact.prompt], { type: 'text/plain' })
          })
          // Permission can be denied before the request resolves. Keep a later
          // preparation failure handled even if the clipboard never reads it.
          void text.catch(() => {})
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/plain': text,
            }),
          ])
          if (!(await prepared)) return
        } else {
          const artifact = await prepared
          if (!artifact) return
          await navigator.clipboard.writeText(artifact.prompt)
        }
        notify('success', 'Copied!', 'plan-request-copy')
      } else {
        const artifact = await prepared
        if (!artifact) return
        if (action === 'inspect') setInspecting(true)
        else {
          const url = URL.createObjectURL(new Blob([artifact.json], { type: 'application/json' }))
          const anchor = document.createElement('a')
          anchor.href = url
          anchor.download = `plan-request-${artifact.requestId}.json`
          anchor.click()
          setTimeout(() => URL.revokeObjectURL(url), 1000)
          notify('success', 'JSON request downloaded.', 'plan-request-download')
        }
      }
    } catch {
      const artifact = await prepared
      if (artifact) {
        setInspecting(true)
        reportError(
          action === 'copy'
            ? 'Clipboard access is unavailable. Select and copy the text in Shared data.'
            : 'The download could not start. Your request is available in Shared data.',
        )
      }
    } finally {
      shareBusy.current = false
      setSharing(null)
    }
  }

  return (
    <Container
      className={[styles.screen, stage !== 'all' && styles.embedded].filter(Boolean).join(' ')}
      aria-label={`Training plan for ${goalName}`}
    >
      {serverError && setup && (
        <div className={styles.paddedCard}>
          <p className={styles.hint}>
            Reload the saved schedule to retry with the latest constraints. Local constraint edits
            are replaced; your workout window, background and response text are kept.
          </p>
          <div className={styles.actions}>
            <Button variant="secondary" disabled={pending} onClick={() => void open()}>
              Reload saved schedule
            </Button>
          </div>
        </div>
      )}
      {!setup || !constraints ? (
        <Card className={styles.paddedCard}>
          <p>
            Choose what to share before exporting. Garmin data comes only from your saved manual
            syncs.
          </p>
          <Button loading={pending} onClick={() => void open()}>
            Start request
          </Button>
          {pending && (
            <SkeletonRegion label="Preparing training setup">
              <Skeleton shape="value" />
              <SkeletonFields count={4} />
            </SkeletonRegion>
          )}
        </Card>
      ) : (
        <>
          <form
            id={formId}
            aria-busy={pending || undefined}
            onSubmit={(event) => {
              event.preventDefault()
              if (stage === 'constraints') void preview()
              else void share('copy')
            }}
            onInvalidCapture={(event) => {
              if (event.target instanceof HTMLElement) {
                const panel = event.target.closest('details')
                if (panel) panel.open = true
              }
            }}
          >
            {stage !== 'exchange' && (
              <Card className={`${styles.paddedCard} ${styles.scheduleCard}`}>
                <SectionHeading icon={CalendarDays} title="Training schedule" iconVariant="plain" />
                <fieldset disabled={pending} className={styles.scheduleFields}>
                  <legend className={styles.visuallyHidden}>Training schedule</legend>
                  {keepConstraints && (
                    <p>
                      Saved schedule: {constraints.sessionsPerWeek} sessions per week,{' '}
                      {constraints.maxSessionMinutes ?? 'no maximum'} minutes per session. Available
                      weekdays:{' '}
                      {constraints.availableWeekdays.map((day) => weekdays[day]).join(', ')}. Your
                      goal and saved schedule stay the same. Phase estimates may be revised.
                    </p>
                  )}
                  {allowEventDate && (
                    <>
                      <Checkbox
                        id="planning-event"
                        label="Prepare for a dated race or event"
                        checked={planningEvent}
                        onChange={(e) => {
                          setPlanningEvent(e.target.checked)
                          invalidate()
                          if (!e.target.checked) setConstraints({ ...constraints, eventDate: null })
                        }}
                      />
                      {planningEvent && (
                        <>
                          <p>
                            A real-world event date constrains this Plan. Your Goal stays
                            open-ended. We check preparation feasibility against your running
                            history.
                          </p>
                          <DateField
                            id="plan-event-date"
                            label="Event date"
                            optional
                            value={constraints.eventDate ?? ''}
                            min={today}
                            onChange={(value) => {
                              invalidate()
                              setConstraints({ ...constraints, eventDate: value || null })
                            }}
                          />
                          {legacyTargetDate && !constraints.eventDate && (
                            <Button
                              variant="secondary"
                              onClick={() => {
                                invalidate()
                                setConstraints({ ...constraints, eventDate: legacyTargetDate })
                              }}
                            >
                              Use previous date ({formatLocalDate(legacyTargetDate, locale)}) as my
                              event date
                            </Button>
                          )}
                        </>
                      )}
                    </>
                  )}
                  <div className={styles.scheduleGrid}>
                    {!keepConstraints && (
                      <>
                        <FormField
                          id="sessions"
                          label="Sessions per week"
                          type="number"
                          min={1}
                          max={7}
                          required
                          value={constraints.sessionsPerWeek}
                          onChange={(e) => {
                            invalidate()
                            setConstraints({
                              ...constraints,
                              sessionsPerWeek: Number(e.target.value),
                            })
                          }}
                        />
                      </>
                    )}
                    <DateField
                      id="detail-start"
                      label={keepConstraints ? 'Next workouts start' : 'Plan starts'}
                      locale={locale}
                      min={laterStart({ ...setup, constraints }, today)}
                      max={constraints.eventDate ?? undefined}
                      value={start}
                      onChange={(value) => {
                        invalidate()
                        setStart(value)
                      }}
                    />
                    <Select
                      id="window-length"
                      label="Generate workouts for"
                      value={length}
                      options={[
                        { value: '14', label: 'Next 2 weeks' },
                        { value: '21', label: 'Next 3 weeks' },
                        { value: '28', label: 'Next 4 weeks' },
                      ]}
                      onChange={(value) => {
                        invalidate()
                        setLength(value)
                      }}
                    />
                    {!keepConstraints && (
                      <div className={styles.timeLimit}>
                        <FormField
                          id="duration"
                          label="Session time limit"
                          aria-label="Session time limit in minutes"
                          placeholder="No limit"
                          type="number"
                          min={5}
                          max={1440}
                          value={constraints.maxSessionMinutes ?? ''}
                          onChange={(e) => {
                            invalidate()
                            setConstraints({
                              ...constraints,
                              maxSessionMinutes: e.target.value ? Number(e.target.value) : null,
                            })
                          }}
                        />
                        <span className={styles.inputUnit} aria-hidden="true">
                          min
                        </span>
                      </div>
                    )}
                  </div>
                  <p className={styles.hint}>
                    Generate the next few weeks now; refresh your workouts as you progress.
                  </p>
                  {!keepConstraints && (
                    <div className={styles.daySection}>
                      <WeekdayPicker
                        value={constraints.availableWeekdays}
                        sessions={constraints.sessionsPerWeek}
                        onChange={(availableWeekdays) => {
                          invalidate()
                          setConstraints({ ...constraints, availableWeekdays })
                        }}
                      />
                    </div>
                  )}
                </fieldset>
              </Card>
            )}
            {stage !== 'exchange' && (
              <Card className={styles.paddedCard}>
                <SectionHeading
                  icon={UserRound}
                  title="Your running background"
                  iconVariant="plain"
                />
                <Select
                  id="experience"
                  label="Current running background"
                  value={background.experience}
                  disabled={pending}
                  options={[
                    { value: 'unknown', label: 'Not specified' },
                    { value: 'new_runner', label: 'New to running' },
                    { value: 'returning_runner', label: 'Returning after a break' },
                    { value: 'currently_training', label: 'Currently training regularly' },
                  ]}
                  onChange={(experience) => {
                    invalidate()
                    setBackground({ ...background, experience })
                  }}
                />
                <p className={styles.hint}>
                  Saved with your training preferences when you continue. Optional health data can
                  be added in Step 2.
                </p>
              </Card>
            )}
            {stage !== 'constraints' && (
              <Card className={styles.paddedCard}>
                <SectionHeading icon={FileJson} title="Request for ChatGPT" iconVariant="plain" />
                <p className={styles.hint} aria-label="Selected data categories">
                  Always includes your goal, training schedule, running background and available
                  running history.
                </p>
                <fieldset disabled={pending} className={styles.optionalHealth}>
                  <legend>
                    <span className={styles.optionalHealthLegend}>
                      Optional health data
                      <InfoTooltip label="About optional health data">
                        Excluded unless you opt in. Only available saved information is shared.
                      </InfoTooltip>
                    </span>
                  </legend>
                  <Checkbox
                    label="Include stored sleep, resting heart rate and sufficiently covered HRV"
                    checked={consent.recovery}
                    onChange={(event) => {
                      changeConsent({ ...consent, recovery: event.target.checked })
                    }}
                  />
                  <Checkbox
                    label="Include saved workout effort, discomfort and stopped-early feedback"
                    hint="Sensitive optional feedback is excluded from ChatGPT unless you select it here."
                    checked={consent.assessmentFeedback ?? false}
                    onChange={(event) => {
                      setFeedbackConsentExplicit(true)
                      changeConsent({ ...consent, assessmentFeedback: event.target.checked })
                    }}
                  />
                  <Checkbox
                    label="Include saved pain, fatigue and recovery limitations"
                    checked={consent.limitationsOrFatigue}
                    onChange={(event) => {
                      changeConsent({ ...consent, limitationsOrFatigue: event.target.checked })
                    }}
                  />
                </fieldset>
                <div className={styles.actions}>
                  <Button
                    variant="secondary"
                    loading={sharing === 'inspect'}
                    disabled={pending || blocked}
                    onClick={() => void share('inspect')}
                  >
                    Preview exact shared data
                  </Button>
                  <Button type="submit" disabled={pending || blocked}>
                    <Copy size={18} strokeWidth={2} aria-hidden="true" />
                    Copy prompt
                  </Button>
                  <Button
                    variant="secondary"
                    loading={sharing === 'download'}
                    disabled={pending || blocked}
                    onClick={() => void share('download')}
                  >
                    <Download size={18} strokeWidth={2} aria-hidden="true" />
                    Download JSON
                  </Button>
                </div>
              </Card>
            )}
            {stage === 'constraints' && !formId && (
              <div className={styles.actions}>
                <Button type="submit" loading={pending}>
                  Continue
                </Button>
              </div>
            )}
          </form>
          {result && inspecting && stage !== 'constraints' && (
            <Dialog
              open
              title="Shared data"
              size="wide"
              scroll="body"
              onClose={() => setInspecting(false)}
              description="This is the exact prompt and request you can share with ChatGPT."
              actions={
                <Button variant="secondary" onClick={() => setInspecting(false)}>
                  Close
                </Button>
              }
            >
              <pre className={styles.exactData} tabIndex={0} aria-label="Exact prompt and request">
                {result.prompt}
              </pre>
            </Dialog>
          )}
        </>
      )}
    </Container>
  )
}

function laterStart(setup: ExportSetup, today = setup.today) {
  const firstAllowed = setup.mode === 'refresh' ? addHealthDays(today, 1) : today
  return setup.constraints.startDate && setup.constraints.startDate > firstAllowed
    ? setup.constraints.startDate
    : firstAllowed
}
