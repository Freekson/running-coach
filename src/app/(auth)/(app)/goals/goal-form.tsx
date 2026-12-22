'use client'

import { useId, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { CalendarDays, ChartNoAxesColumnIncreasing, Flag, Target } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { FormField } from '@/components/ui/FormField'
import { InfoTooltip } from '@/components/ui/InfoTooltip'
import { Select } from '@/components/ui/Select'
import type { GoalFields, GoalSurface, GoalType } from './goal-view'
import { goalInput } from './goal-view'
import {
  evaluateGoalFeasibility,
  hasRecentRecordedActivity,
  GoalFeasibilityFeedbackError,
  type FeasibilityContext,
  type GoalFeasibility,
} from '@/lib/goal-feasibility'
import { GoalFeasibilityFeedback } from './goal-feasibility-feedback'
import styles from './goals.module.scss'

export const goalTypes = [
  {
    value: 'PERFORMANCE',
    label: 'Performance',
    description: 'Reach a target result',
    icon: Target,
  },
  { value: 'COMPLETION', label: 'Completion', description: 'Finish a run or race', icon: Flag },
  {
    value: 'VOLUME',
    label: 'Volume',
    description: 'Reach a distance target',
    icon: ChartNoAxesColumnIncreasing,
  },
  { value: 'CONSISTENCY', label: 'Consistency', description: 'Run regularly', icon: CalendarDays },
] as const satisfies readonly {
  value: GoalType
  label: string
  description: string
  icon: typeof Target
}[]

const surfaces = [
  { value: 'ANY', label: 'Any' },
  { value: 'ROAD', label: 'Road' },
  { value: 'TRACK', label: 'Track' },
  { value: 'TRAIL', label: 'Trail' },
  { value: 'TREADMILL', label: 'Treadmill' },
] as const

const emptyGoal: GoalFields = {
  name: '',
  type: 'PERFORMANCE',
  distanceKm: '',
  targetTime: '',
  durationWeeks: '8',
  surface: 'ANY',
  elevationGainM: '',
  sessionsPerWeek: '',
  measurementWindow: 'WEEK',
}

export function GoalForm({
  initial,
  onSave,
  onClose,
  feasibilityContext,
}: {
  initial?: GoalFields
  onSave: (fields: GoalFields) => Promise<void>
  onClose: () => void
  feasibilityContext?: FeasibilityContext
}) {
  const id = useId()
  const [fields, setFields] = useState<GoalFields>(initial ?? emptyGoal)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [serverAssessment, setServerAssessment] = useState<GoalFeasibility>()
  let assessment: GoalFeasibility | undefined = serverAssessment
  try {
    if (!assessment && feasibilityContext)
      assessment = evaluateGoalFeasibility(goalInput(fields), {
        ...feasibilityContext,
        background: fields.runningBackground ?? feasibilityContext.background,
      })
  } catch {
    /* Partially entered fields retain their normal field validation. */
  }
  const update = <Key extends keyof GoalFields>(key: Key, value: GoalFields[Key]) => {
    setFields((previous) => ({ ...previous, [key]: value }))
    setError('')
    setServerAssessment(undefined)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    if (assessment?.status === 'blocked') {
      setError(assessment.message)
      return
    }
    if (initial && !fields.name.trim()) {
      setError('Enter a goal name.')
      return
    }
    try {
      goalInput(fields)
    } catch (error) {
      setError(error instanceof z.ZodError ? error.issues[0].message : 'Check the goal fields.')
      return
    }
    setPending(true)
    setError('')
    try {
      await onSave({ ...fields, name: fields.name.trim() })
      onClose()
    } catch (error) {
      if (error instanceof GoalFeasibilityFeedbackError) setServerAssessment(error.assessment)
      else setError('Your goal could not be saved. Please try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open
      title={initial ? 'Edit goal' : 'Create goal'}
      size="wide"
      className={styles.goalDialog}
      description="Choose what you want to achieve."
      onClose={onClose}
      pending={pending}
    >
      <form onSubmit={submit} className={styles.form}>
        <fieldset className={styles.typePicker} disabled={pending}>
          <legend className={styles.srOnly}>Goal type</legend>
          {goalTypes.map(({ value, label, description, icon: Icon }) => (
            <label key={value} className={styles.typeOption}>
              <input
                type="radio"
                name={`${id}-type`}
                value={value}
                checked={fields.type === value}
                onChange={() => {
                  update('type', value)
                  if (value === 'CONSISTENCY' && !fields.sessionsPerWeek)
                    update('sessionsPerWeek', '3')
                }}
              />
              <span className={styles.typeTitle}>
                <Icon size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                {label}
              </span>
              <span>{description}</span>
            </label>
          ))}
        </fieldset>
        <FormField
          id={`${id}-name`}
          label="Goal name"
          required={Boolean(initial)}
          optional={!initial}
          maxLength={160}
          placeholder={initial ? undefined : 'Leave blank to generate a name'}
          hint={initial ? undefined : 'We’ll create a unique name from your goal type and targets.'}
          value={fields.name}
          onChange={(event) => update('name', event.target.value)}
          disabled={pending}
        />
        <div className={styles.fieldGrid}>
          {fields.type === 'CONSISTENCY' ? (
            <FormField
              id={`${id}-sessions`}
              label="Runs per week"
              type="number"
              min={1}
              max={7}
              step={1}
              required
              value={fields.sessionsPerWeek}
              onChange={(event) => update('sessionsPerWeek', event.target.value)}
              disabled={pending}
            />
          ) : (
            <FormField
              id={`${id}-distance`}
              label="Distance (km)"
              type="number"
              min={0.001}
              step="any"
              required
              placeholder="3"
              value={fields.distanceKm}
              onChange={(event) => update('distanceKm', event.target.value)}
              disabled={pending}
            />
          )}
          {fields.type === 'PERFORMANCE' && (
            <FormField
              id={`${id}-time`}
              label="Target time"
              required
              placeholder="00:10:00"
              pattern="[0-9]{1,3}:[0-5][0-9]:[0-5][0-9]"
              title="Use hours:minutes:seconds, for example 00:10:00"
              value={fields.targetTime}
              onChange={(event) => update('targetTime', event.target.value)}
              disabled={pending}
            />
          )}
          {fields.type === 'VOLUME' && (
            <Select
              id={`${id}-window`}
              label="Measurement window"
              value={fields.measurementWindow}
              options={[
                { value: 'WEEK', label: 'Per week' },
                { value: 'MONTH', label: 'Per month' },
                { value: 'YEAR', label: 'Per year' },
              ]}
              onChange={(value) => update('measurementWindow', value)}
              disabled={pending}
            />
          )}
          {fields.type === 'CONSISTENCY' && (
            <FormField
              id={`${id}-duration`}
              label="Duration (weeks)"
              labelAction={
                <InfoTooltip label="About consistency duration">
                  Number of consecutive weeks to meet your weekly running target.
                </InfoTooltip>
              }
              type="number"
              min={2}
              max={104}
              step={1}
              required
              value={fields.durationWeeks ?? '8'}
              onChange={(event) => update('durationWeeks', event.target.value)}
              disabled={pending}
            />
          )}
          <Select<GoalSurface>
            id={`${id}-surface`}
            label="Surface"
            options={surfaces}
            value={fields.surface}
            onChange={(value) => update('surface', value)}
            disabled={pending}
          />
          {feasibilityContext?.background === 'unknown' && (
            <Select
              id={`${id}-background`}
              label="Current running background"
              value={fields.runningBackground ?? 'unknown'}
              options={[
                { value: 'unknown', label: 'Not specified' },
                { value: 'new_runner', label: 'New to running' },
                { value: 'returning_runner', label: 'Returning after a break' },
                { value: 'currently_training', label: 'Currently training regularly' },
              ]}
              onChange={(value) => update('runningBackground', value)}
              disabled={pending}
            />
          )}
          {initial?.elevationGainM && fields.type !== 'CONSISTENCY' && (
            <FormField
              id={`${id}-elevation`}
              label="Elevation gain (m)"
              optional
              type="number"
              min={0}
              step={1}
              value={fields.elevationGainM}
              onChange={(event) => update('elevationGainM', event.target.value)}
              disabled={pending}
            />
          )}
        </div>
        {assessment && (
          <GoalFeasibilityFeedback
            assessment={assessment}
            recentActivity={Boolean(
              feasibilityContext && hasRecentRecordedActivity(feasibilityContext),
            )}
            disabled={pending}
            onAlternative={(alternative) => {
              if (alternative.kind === 'starter') {
                update('type', 'COMPLETION')
                update('distanceKm', String((alternative.distanceMeters ?? 5000) / 1000))
                update('targetTime', '')
              }
              if (alternative.targetCount)
                update('sessionsPerWeek', String(alternative.targetCount))
            }}
          />
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <footer className={styles.actions}>
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={pending} disabled={assessment?.status === 'blocked'}>
            {pending ? 'Saving goal…' : 'Save goal'}
          </Button>
        </footer>
      </form>
    </Dialog>
  )
}
