'use client'

import { useEffect, useState } from 'react'
import { CalendarDays, Copy, Download, FileJson, UserRound } from 'lucide-react'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { DateField } from '@/components/ui/DateField'
import { FormField } from '@/components/ui/FormField'
import { Select } from '@/components/ui/Select'
import { useToast } from '@/components/ui/Toast'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { addHealthDays } from '@/lib/health-history'
import { planConstraintsSchema, resolveAthleteTimezone } from '@/lib/plan-constraints'
import { localDateSchema } from '@/lib/goals'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import {
  defaultExportConsent,
  type ExportArtifact,
  type ExportBackground,
  type ExportConsent,
  type ExportSetup,
  type ExportSelection,
} from '@/lib/plan-export'
import styles from './plan-export.module.scss'
import { ContextPreview } from './context-preview'
import { normalizeExportFormState, type ExportFormState } from './plan-export-state'
import { WeekdayPicker } from './weekday-picker'

type Result<T> = { success: true; value: T } | { success: false; error: string }
type Props = {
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
  onOpen: (input: { goalId: string; browserTimezone?: string }) => Promise<Result<ExportSetup>>
  onPreview: (input: ExportSelection) => Promise<Result<ExportArtifact>>
  onSchedule: (input: {
    draftId: string
    expectedVersion: number
    constraints: ExportSetup['constraints']
  }) => Promise<Result<{ version: number; constraints: ExportSetup['constraints'] }>>
}
const consentLabels: Record<keyof ExportConsent, string> = {
  recordedActivityMetrics: 'Include recorded running distance, duration, pace and continuity',
  activityHeartRate: 'Include heart rate paired with each run',
  recordedLaps: 'Include available stored lap splits',
  athleteReport: 'Include my saved running background and training preferences',
  limitationsOrFatigue: 'Include my pain, fatigue and recovery limitations',
  recovery: 'Include stored sleep, resting heart rate and sufficiently covered HRV',
}
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function PlanExportScreen({
  goalId,
  goalName,
  initialSetup,
  onOpen,
  onPreview,
  onSchedule,
  stage = 'all',
  formId,
  preserveConstraints = false,
  initialState,
  onStateChange,
  onPendingChange,
  onContinue,
  onInvalidate,
}: Props) {
  const locale = useBrowserLocale()
  const notify = useToast()
  function reportError(message: string) {
    notify('error', message, 'plan-creation-error')
  }
  const restored = initialState ? normalizeExportFormState(initialState) : undefined
  const [setup, setSetup] = useState(initialSetup)
  const keepConstraints = preserveConstraints || setup?.mode === 'refresh'
  const [constraints, setConstraints] = useState(
    preserveConstraints || initialSetup?.mode === 'refresh'
      ? initialSetup?.constraints
      : (initialState?.constraints ?? initialSetup?.constraints),
  )
  const [consent, setConsent] = useState<ExportConsent>(
    initialState?.consent ?? { ...defaultExportConsent },
  )
  const [background, setBackground] = useState<ExportBackground>(
    restored?.background ?? {
      experience: 'new_runner',
      firstWorkoutEver: null,
    },
  )
  const [start, setStart] = useState(
    initialState?.start ?? (initialSetup ? laterStart(initialSetup) : ''),
  )
  const [length, setLength] = useState<'14' | '21' | '28'>(initialState?.length ?? '28')
  const [result, setResult] = useState<ExportArtifact | undefined>(restored?.result)
  const [pending, setPending] = useState(false)
  const [serverError, setServerError] = useState(false)
  const [notice, setNotice] = useState('')
  const [race, setRace] = useState(
    initialState?.race ?? {
      date: '',
      distance: '',
      seconds: '',
      kind: 'race' as 'race' | 'test' | 'historical_pb',
    },
  )
  const Container = stage === 'all' ? 'main' : 'section'

  useEffect(() => {
    onStateChange?.({ constraints, consent, background, start, length, result, race })
  }, [constraints, consent, background, start, length, result, race, onStateChange])
  useEffect(() => {
    onPendingChange?.(pending)
  }, [pending, onPendingChange])

  function invalidate() {
    onInvalidate?.()
    setResult(undefined)
    setNotice('')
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
      setStart(laterStart(response.value))
      invalidate()
    } catch {
      reportError('The request could not be opened. Please try again.')
    } finally {
      setPending(false)
    }
  }
  async function preview() {
    if (!setup || !constraints) return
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
      if (!localDateSchema.safeParse(start).success || start <= setup.today) {
        reportError('Choose a training start date from tomorrow onward.')
        return
      }
      if (constraints.startDate && start < constraints.startDate) {
        reportError('Workouts cannot start before the overall strategy start date.')
        return
      }
      if (setup.goalDate && addHealthDays(start, Number(length) - 1) > setup.goalDate) {
        reportError(
          'Choose a start date and workout window that finish on or before your goal date.',
        )
        return
      }
    }
    const constraintsChanged =
      !keepConstraints && JSON.stringify(constraints) !== JSON.stringify(setup.constraints)
    setPending(true)
    if (stage !== 'constraints' || constraintsChanged) invalidate()
    try {
      let version = setup.version
      let currentSetup = setup
      if (constraintsChanged) {
        const saved = await onSchedule({
          draftId: setup.draftId,
          expectedVersion: version,
          constraints,
        })
        if (!saved.success) {
          reportError(saved.error)
          setServerError(true)
          return
        }
        version = saved.value.version
        currentSetup = { ...setup, version, constraints: saved.value.constraints }
        setSetup(currentSetup)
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
        ...(consent.athleteReport
          ? {
              background: {
                ...background,
                ...(race.date || race.distance || race.seconds
                  ? {
                      raceOrTestResults: [
                        {
                          date: race.date,
                          distanceMeters: Number(race.distance),
                          elapsedSeconds: Number(race.seconds),
                          kind: race.kind,
                        },
                      ],
                    }
                  : {}),
              },
            }
          : {}),
      })
      if (!response.success) {
        reportError(response.error)
        setServerError(true)
        return
      }
      setResult(response.value)
      setNotice('Request saved. Review the exact data below before sharing it with ChatGPT.')
    } catch {
      reportError('The preview could not be prepared. Check the date window and try again.')
      setServerError(true)
    } finally {
      setPending(false)
    }
  }
  async function copy() {
    if (!result) return
    try {
      await navigator.clipboard.writeText(result.prompt)
      setNotice('Prompt copied.')
    } catch {
      reportError('Clipboard access is unavailable. Select and copy the prompt below.')
    }
  }
  function download() {
    if (!result) return
    const url = URL.createObjectURL(new Blob([result.json], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `plan-request-${result.requestId}.json`
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setNotice('JSON download started.')
  }

  return (
    <Container
      className={[styles.screen, stage !== 'all' && styles.embedded].filter(Boolean).join(' ')}
    >
      {stage === 'all' && (
        <>
          <ButtonLink href="/app/goals" variant="secondary">
            Back to goals
          </ButtonLink>
          <header>
            <h1>Plan request</h1>
            <p>{goalName}</p>
            <p>
              Prepare a request to take into ChatGPT. Review its suggestions before importing and
              approving a plan. No API key is needed.
            </p>
          </header>
        </>
      )}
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
      <p role="status" className={!notice ? styles.visuallyHidden : undefined}>
        {notice}
      </p>
      {!setup || !constraints ? (
        <Card className={styles.paddedCard}>
          <p>
            Choose what to share before exporting. Garmin data comes only from your saved manual
            syncs.
          </p>
          <Button loading={pending} onClick={() => void open()}>
            Start request
          </Button>
        </Card>
      ) : (
        <>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault()
              void preview()
            }}
            onChange={invalidate}
          >
            {stage !== 'exchange' && (
              <Card className={`${styles.paddedCard} ${styles.scheduleCard}`}>
                <SectionHeading icon={CalendarDays} title="Training schedule" iconVariant="plain" />
                <fieldset disabled={pending} className={styles.scheduleFields}>
                  <legend className={styles.visuallyHidden}>Training schedule</legend>
                  {keepConstraints && (
                    <p>
                      Saved constraints: {constraints.sessionsPerWeek} sessions per week,{' '}
                      {constraints.maxSessionMinutes ?? 'no maximum'} minutes per session. Available
                      weekdays:{' '}
                      {constraints.availableWeekdays.map((day) => weekdays[day]).join(', ')}. The
                      goal, constraints and approved macro strategy are preserved.
                    </p>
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
                      min={laterStart({ ...setup, constraints })}
                      max={setup.goalDate ?? undefined}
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
                  Saved with your draft in this browser and selected for export by default. You can
                  change what you share in Step 2.
                </p>
              </Card>
            )}
            {stage !== 'constraints' && (
              <>
                <fieldset disabled={pending} className={styles.group}>
                  <legend>Privacy choices</legend>
                  <p>
                    Your goal and saved schedule are included. Available running history, distance,
                    duration, pace, consistency, per-run heart rate, stored FIT lap splits and
                    running background are selected by default. Uncheck any category below to
                    exclude it. Sleep, HRV, resting heart rate and pain/fatigue notes stay off
                    unless you select them. These choices apply to both the copied prompt and
                    downloaded request.
                  </p>
                  <p>
                    Preparing a preview uses only your saved data. Nothing is sent to ChatGPT and no
                    Garmin sync starts. Private account/provider IDs, credentials, precise GPS and
                    raw FIT files are excluded. Review your goal title and any text before sharing.
                  </p>
                  {Object.entries(consentLabels).map(([key, label]) => {
                    const field = key as keyof ExportConsent
                    const disabled =
                      ((field === 'activityHeartRate' || field === 'recordedLaps') &&
                        !consent.recordedActivityMetrics) ||
                      (field === 'limitationsOrFatigue' && !consent.athleteReport)
                    return (
                      <label key={field} className={styles.choice}>
                        <input
                          type="checkbox"
                          checked={consent[field]}
                          disabled={disabled}
                          onChange={(e) => {
                            invalidate()
                            setConsent({
                              ...consent,
                              [field]: e.target.checked,
                              ...(field === 'recordedActivityMetrics' && !e.target.checked
                                ? { activityHeartRate: false, recordedLaps: false }
                                : {}),
                              ...(field === 'athleteReport' && !e.target.checked
                                ? { limitationsOrFatigue: false }
                                : {}),
                            })
                          }}
                        />
                        {label}
                      </label>
                    )
                  })}
                </fieldset>
                {consent.athleteReport && (
                  <fieldset disabled={pending} className={styles.group}>
                    <legend>Additional training context (optional)</legend>
                    <p>Add context that helps adapt your plan. Leave any field blank to skip it.</p>
                    <div className={styles.grid}>
                      {(
                        [
                          'previousExperience',
                          'easyEffort',
                          'crossTraining',
                          'preferredWorkoutTypes',
                          ...(consent.limitationsOrFatigue
                            ? ['limitationsOrFatigue' as const]
                            : []),
                        ] as const
                      ).map((key) => (
                        <FormField
                          key={key}
                          id={key}
                          label={
                            {
                              previousExperience:
                                'Previous experience, breaks, travel or availability',
                              easyEffort: 'Perceived easy effort or pace (include units)',
                              crossTraining: 'Cross-training and other workload',
                              preferredWorkoutTypes: 'Workout preferences',
                              limitationsOrFatigue: 'Pain, fatigue or recovery limits',
                            }[key]
                          }
                          optional
                          maxLength={1000}
                          value={background[key] ?? ''}
                          onChange={(e) => {
                            invalidate()
                            setBackground({ ...background, [key]: e.target.value })
                          }}
                        />
                      ))}
                    </div>
                    <fieldset className={styles.group}>
                      <legend>Dated race or test result (optional)</legend>
                      <p>
                        Leave all fields blank to skip. Historical personal bests are background,
                        not proof of current form.
                      </p>
                      <div className={styles.grid}>
                        <DateField
                          id="race-date"
                          label="Result date"
                          optional
                          max={setup.today}
                          value={race.date}
                          onChange={(date) => {
                            invalidate()
                            setRace({ ...race, date })
                          }}
                        />
                        <FormField
                          id="race-distance"
                          label="Result distance (meters)"
                          type="number"
                          min={1}
                          optional
                          value={race.distance}
                          onChange={(e) => {
                            invalidate()
                            setRace({ ...race, distance: e.target.value })
                          }}
                        />
                        <FormField
                          id="race-seconds"
                          label="Result time (seconds)"
                          type="number"
                          min={1}
                          optional
                          value={race.seconds}
                          onChange={(e) => {
                            invalidate()
                            setRace({ ...race, seconds: e.target.value })
                          }}
                        />
                        <Select
                          id="result-kind"
                          label="Result type"
                          value={race.kind}
                          options={[
                            { value: 'race', label: 'Race' },
                            { value: 'test', label: 'Test' },
                            { value: 'historical_pb', label: 'Historical personal best' },
                          ]}
                          onChange={(kind) => {
                            invalidate()
                            setRace({ ...race, kind })
                          }}
                        />
                      </div>
                    </fieldset>
                  </fieldset>
                )}
              </>
            )}
            {!(stage === 'constraints' && formId) && (
              <div className={styles.actions}>
                <Button type="submit" loading={pending}>
                  {stage === 'constraints' ? 'Continue' : 'Prepare export preview'}
                </Button>
              </div>
            )}
          </form>
          {result && stage !== 'constraints' && (
            <Card className={styles.preview}>
              <SectionHeading icon={FileJson} title="Training context and export preview" />
              <p>
                Saved request {result.requestId} · {result.bytes.toLocaleString()} bytes. Null means
                unknown or excluded, never zero training. Missing Garmin records do not prove
                inactivity.
              </p>
              <p>
                The exact request below includes coverage windows, last manual sync, excluded
                duplicates and run/lap truncation counts. Recovery and background appear only when
                selected. Past session outcomes without reliable completion evidence remain unknown.
              </p>
              <p>
                Change a choice above to discard this preview and prepare a new request. Only the
                current preview can be copied or downloaded here.
              </p>
              <ContextPreview json={result.json} />
              <div className={styles.actions}>
                <Button onClick={() => void copy()}>
                  <Copy size={18} strokeWidth={2} aria-hidden="true" />
                  Copy Prompt
                </Button>
                <Button variant="secondary" onClick={download}>
                  <Download size={18} strokeWidth={2} aria-hidden="true" />
                  Download JSON
                </Button>
              </div>
              <details open>
                <summary>Inspect request and training context</summary>
                <pre tabIndex={0}>
                  {JSON.stringify(
                    (JSON.parse(result.json) as { request: unknown }).request,
                    null,
                    2,
                  )}
                </pre>
              </details>
              <label htmlFor="copy-prompt">Copy-ready prompt</label>
              <textarea
                id="copy-prompt"
                className="field"
                readOnly
                value={result.prompt}
                rows={10}
              />
            </Card>
          )}
        </>
      )}
    </Container>
  )
}

function laterStart(setup: ExportSetup) {
  const tomorrow = addHealthDays(setup.today, 1)
  return setup.constraints.startDate && setup.constraints.startDate > tomorrow
    ? setup.constraints.startDate
    : tomorrow
}
