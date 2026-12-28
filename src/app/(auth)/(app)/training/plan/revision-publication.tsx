'use client'

import { useEffect, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Dialog, ConfirmDialog } from '@/components/ui/Dialog'
import { useToast } from '@/components/ui/Toast'
import {
  intervalsPaceConsentDescription,
  type IntervalsPaceConsent,
} from '@/lib/intervals-pace-consent'
import { intervalsPaceMessages } from '@/lib/intervals-pace-status'
import {
  planPublicationStatus,
  type PlanPublicationStatus,
  type RevisionPublicationPreview,
} from '@/lib/plan-publication'
import type { WorkoutNode } from '@/schemas/workout-definition.v1'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import {
  isStalePublication,
  publicationStatusLabel,
  type PublicationSummary,
} from '@/lib/workout-publication'
import styles from './new/plan-wizard.module.scss'
import reviewStyles from './revision-publication.module.scss'

function publicationErrorCopy(code: string) {
  if (code === 'OBSOLETE_BASELINE_VERIFIED') return 'Previous publication checked'
  if (code === 'OBSOLETE_INTENT') return 'Workout changed; review the current plan'
  return (
    Object.entries(intervalsPaceMessages).find(([known]) => known === code)?.[1] ??
    code.replaceAll('_', ' ')
  )
}

const operationLabels = {
  CREATE: 'Add',
  UPDATE: 'Update',
  RESCHEDULE: 'Reschedule',
  CANCEL: 'Remove',
} as const

const operationGroups = [
  { operation: 'CREATE', label: 'Additions' },
  { operation: 'UPDATE', label: 'Updates' },
  { operation: 'RESCHEDULE', label: 'Date changes' },
  { operation: 'CANCEL', label: 'Removals' },
] as const

type Result<T> =
  | { success: true; value: T }
  | { success: false; error: string; paceConfirmation?: IntervalsPaceConsent }
type Receipt = PublicationSummary & {
  workoutName: string
  scheduledDate: string
  recoveryOnly?: true
}
type Change = RevisionPublicationPreview['changes'][number]
type PaceConfirmation = {
  workoutId: string
  reviewToken: string
  after: Change['after']
  consent: IntervalsPaceConsent
}

export type PublicationActions = {
  onPreview: (input: {
    planId: string
    expectedRevisionId: string
  }) => Promise<Result<RevisionPublicationPreview>>
  onSend: (input: {
    planId: string
    expectedRevisionId: string
    workoutId: string
    reviewToken: string
    confirm: true
    paceConsent?: IntervalsPaceConsent
  }) => Promise<Result<PublicationSummary>>
}

function summarizedChanges(changes: Change[]) {
  const counts = operationGroups.flatMap(({ operation }) => {
    const count = changes.filter(
      (change) => !change.recovery && change.operation === operation,
    ).length
    return count ? [`${count} to ${operationLabels[operation].toLowerCase()}`] : []
  })
  const checks = changes.filter((change) => change.recovery).length
  if (checks) counts.push(`${checks} to check`)
  return counts.join(' · ')
}

export function overviewPublicationStatus(
  status: 'unsent' | 'sent' | 'partial' | 'attention',
): PlanPublicationStatus {
  const labels: Record<'unsent' | 'sent' | 'partial' | 'attention', PlanPublicationStatus> = {
    unsent: 'Not published',
    sent: 'Published to Intervals.icu',
    partial: 'Partially published',
    attention: 'Retry needed',
  }
  return labels[status]
}

export function PublicationStatusBadge({ status }: { status: PlanPublicationStatus }) {
  return (
    <Badge
      role="status"
      tone={
        status === 'Published to Intervals.icu'
          ? 'success'
          : status === 'Retry needed'
            ? 'warning'
            : 'neutral'
      }
    >
      {status}
    </Badge>
  )
}

function stepFields(nodes: WorkoutNode[]): { targets: unknown[]; durations: unknown[] } {
  const targets: unknown[] = []
  const durations: unknown[] = []
  for (const node of nodes) {
    if (node.type === 'repeat') {
      const nested = stepFields(node.steps)
      targets.push(...nested.targets)
      durations.push({ count: node.count, steps: nested.durations })
    } else {
      targets.push(node.target)
      durations.push(node.termination)
    }
  }
  return { targets, durations }
}

function changeSummary(change: Change, locale: string) {
  if (change.recovery) return 'Publication status needs checking'
  if (change.baselineStatus === 'unknown')
    return `${operationLabels[change.operation]} in Intervals.icu. Previously published workout is unknown; review the current workout before publishing.`
  if (change.operation === 'CREATE' || change.operation === 'CANCEL') return ''
  if (!change.before || change.baselineStatus !== 'confirmed')
    return 'Previously published workout is unknown. Review the current workout before publishing.'
  const { before, after } = change
  const parts: string[] = []
  if (before.scheduledDate !== after.scheduledDate)
    parts.push(`Rescheduled from ${formatLocalDate(before.scheduledDate, locale)}`)
  if (before.definition.name !== after.definition.name) parts.push('Name changed')
  if (before.definition.sport !== after.definition.sport)
    parts.push(
      `Sport changed from ${before.definition.sport.toLowerCase()} to ${after.definition.sport.toLowerCase()}`,
    )
  if (JSON.stringify(before.definition.steps) !== JSON.stringify(after.definition.steps)) {
    const previous = stepFields(before.definition.steps)
    const proposed = stepFields(after.definition.steps)
    const durationsChanged =
      JSON.stringify(previous.durations) !== JSON.stringify(proposed.durations)
    const targetsChanged = JSON.stringify(previous.targets) !== JSON.stringify(proposed.targets)
    if (durationsChanged) parts.push('Duration or distance changed')
    if (targetsChanged) parts.push('Targets changed')
    if (!durationsChanged && !targetsChanged) parts.push('Workout steps changed')
  }
  if (before.timezone !== after.timezone) parts.push('Time zone changed')
  return parts.join(' · ') || 'Workout changed'
}

function PublicationChanges({
  changes,
  locale,
  disabled,
  checkingFirst,
  activeWorkoutId,
  onPublish,
}: {
  changes: Change[]
  locale: string
  disabled: boolean
  checkingFirst: boolean
  activeWorkoutId?: string
  onPublish: (change: Change) => void
}) {
  const groups = [
    { label: 'Status checks', rows: changes.filter((change) => change.recovery) },
    ...operationGroups.map(({ operation, label }) => ({
      label,
      rows: changes.filter((change) => !change.recovery && change.operation === operation),
    })),
  ]

  return (
    <div className={reviewStyles.groups}>
      {groups.map(({ label, rows }) =>
        rows.length ? (
          <div className={reviewStyles.group} key={label}>
            <h3>
              {label} ({rows.length})
            </h3>
            <ul aria-label={label} className={reviewStyles.list}>
              {rows.map((change) => {
                const name = change.after.definition.name
                const date = formatLocalDate(change.after.scheduledDate, locale)
                const summary = changeSummary(change, locale)
                const action = change.operation === 'CANCEL' ? 'Remove' : 'Publish'
                return (
                  <li className={reviewStyles.row} key={change.workoutId}>
                    <div className={reviewStyles.rowContent}>
                      <time dateTime={change.after.scheduledDate}>{date}</time>
                      <strong>{name}</strong>
                      {summary && <p>{summary}</p>}
                    </div>
                    {!change.recovery && (
                      <Button
                        variant="secondary"
                        size="compact"
                        disabled={disabled || checkingFirst}
                        loading={change.workoutId === activeWorkoutId}
                        aria-label={`${action} ${name} (${date})`}
                        onClick={() => onPublish(change)}
                      >
                        {action}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null,
      )}
    </div>
  )
}

export function RevisionPublication({
  planId,
  revisionId,
  onPreview,
  onSend,
  initialPreview,
  disconnected = false,
  primaryAction = false,
  assessment = false,
  beforeReview,
  onChooseDate,
  fallbackStatus,
  onChanged,
  showStatus = true,
  onStatusChange,
}: PublicationActions & {
  planId: string
  revisionId: string
  initialPreview?: RevisionPublicationPreview
  disconnected?: boolean
  primaryAction?: boolean
  assessment?: boolean
  fallbackStatus?: 'unsent' | 'sent' | 'partial' | 'attention'
  onChanged?: () => void
  showStatus?: boolean
  onStatusChange?: (status: PlanPublicationStatus | undefined) => void
  beforeReview?: (input: {
    recoveryOnly: boolean
  }) => Promise<{ success: true } | { success: false; error: string }>
  onChooseDate?: () => void
}) {
  const locale = useBrowserLocale()
  const toast = useToast()
  const [preview, setPreview] = useState<RevisionPublicationPreview | undefined>(initialPreview)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [receipts, setReceipts] = useState<Receipt[]>([])
  const [pending, setPending] = useState(false)
  const [progress, setProgress] = useState<{
    name: string
    index: number
    total: number
    checking: boolean
    workoutId?: string
  }>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [paceConfirmation, setPaceConfirmation] = useState<PaceConfirmation>()
  const [recoveryAttempted, setRecoveryAttempted] = useState(false)
  const busy = useRef(false)
  const reviewContent = useRef<HTMLDivElement>(null)

  function closeReview() {
    if (busy.current) return
    setReviewOpen(false)
  }

  async function loadPreview() {
    const result = await onPreview({ planId, expectedRevisionId: revisionId })
    if (!result.success) {
      setPreview(undefined)
      setReviewOpen(false)
      setError(result.error)
      return undefined
    }
    setPreview(result.value)
    return result.value
  }

  async function review() {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    setNotice('')
    setReceipts([])
    setRecoveryAttempted(false)
    try {
      const next = await loadPreview()
      if (!next || (!assessment && !next.changes.length)) return
      if (beforeReview) {
        const prepared = await beforeReview({
          recoveryOnly: next.changes.some((change) => !!change.recovery),
        })
        if (!prepared.success) {
          setError(prepared.error)
          return
        }
      }
      setReviewOpen(true)
    } catch {
      setPreview(undefined)
      setReviewOpen(false)
      setError('Publication could not be checked. Review the changes again before publishing.')
    } finally {
      setPending(false)
      busy.current = false
    }
  }

  async function refreshAfterAction({ returnToReview = true } = {}) {
    try {
      const next = await loadPreview()
      if (next && returnToReview) setReviewOpen(assessment || next.changes.length > 0)
      return next
    } catch {
      setPreview(undefined)
      setReviewOpen(false)
      setError(
        'Publication could not be checked. Review the changes again before retrying. Your approved plan is preserved.',
      )
      return undefined
    }
  }

  function recordReceipt(change: Change, receipt: PublicationSummary) {
    setReceipts((previous) => [
      ...previous.filter((entry) => entry.localWorkoutId !== change.workoutId),
      {
        ...receipt,
        workoutName: change.after.definition.name,
        scheduledDate: change.after.scheduledDate,
        ...(change.recoveryOnly ? { recoveryOnly: true as const } : {}),
      },
    ])
  }

  function recoveryBatch(changes: Change[]) {
    return changes.some((change) => change.recovery)
      ? changes.filter((change) => change.recovery)
      : changes
  }

  async function sendReviewedChanges(batch: Change[], scope: 'batch' | 'workout' = 'batch') {
    if (busy.current || !batch.length) return

    busy.current = true
    if (scope === 'workout') reviewContent.current?.focus({ preventScroll: true })
    setPending(true)
    setError('')
    setNotice('')
    setReceipts([])
    let completed = 0
    let superseded = false
    const recoveryErrors: string[] = []
    try {
      if (beforeReview && batch.some((change) => !change.recovery)) {
        const prepared = await beforeReview({ recoveryOnly: false })
        if (!prepared.success) {
          setReviewOpen(false)
          setError(prepared.error)
          return
        }
      }
      for (const [index, change] of batch.entries()) {
        setProgress({
          name: change.after.definition.name,
          index,
          total: batch.length,
          checking: !!change.recovery,
          workoutId: scope === 'workout' ? change.workoutId : undefined,
        })
        let result: Awaited<ReturnType<PublicationActions['onSend']>>
        try {
          result = await onSend({
            planId,
            expectedRevisionId: revisionId,
            workoutId: change.workoutId,
            reviewToken: change.reviewToken,
            confirm: true,
          })
        } catch (sendError) {
          if (!change.recovery) throw sendError
          recoveryErrors.push(`${change.after.definition.name}: Publication check failed`)
          continue
        }
        if (!result.success) {
          if (change.recovery && !result.paceConfirmation) {
            recoveryErrors.push(`${change.after.definition.name}: ${result.error}`)
            continue
          }
          if (result.paceConfirmation) {
            const refreshed = await onPreview({ planId, expectedRevisionId: revisionId })
            const current = refreshed.success
              ? refreshed.value.changes.find((entry) => entry.workoutId === change.workoutId)
              : undefined
            if (
              refreshed.success &&
              current &&
              JSON.stringify(current.after) === JSON.stringify(change.after)
            ) {
              setPreview(refreshed.value)
              setReviewOpen(false)
              setNotice(
                completed
                  ? `${completed} of ${batch.length} changes were sent. The remaining batch will need a fresh confirmation after pace settings are approved.`
                  : '',
              )
              setPaceConfirmation({
                workoutId: current.workoutId,
                reviewToken: current.reviewToken,
                after: current.after,
                consent: result.paceConfirmation,
              })
              return
            }
            if (!refreshed.success) setError(refreshed.error)
            else
              setError(
                'This workout changed during review. Review the refreshed batch before publishing.',
              )
          } else {
            setError(
              `Could not publish ${change.after.definition.name}: ${result.error}${completed ? ` ${completed} of ${batch.length} changes were sent.` : ''} Review the refreshed changes before retrying.`,
            )
          }
          await refreshAfterAction()
          return
        }
        recordReceipt(change, result.value)
        if (isStalePublication(result.value)) superseded = true
        if (result.value.status !== 'SUCCESS' && !isStalePublication(result.value)) {
          if (change.recovery) {
            recoveryErrors.push(
              `${change.after.definition.name}: ${publicationStatusLabel(result.value.status, result.value.operation)}`,
            )
            continue
          }
          setError(
            `${change.after.definition.name}: ${publicationStatusLabel(result.value.status, result.value.operation)}. Review the current status before retrying.`,
          )
          await refreshAfterAction()
          return
        }
        completed += 1
      }

      const refreshed = await refreshAfterAction()
      if (!refreshed) return
      if (batch.some((change) => change.recovery)) setRecoveryAttempted(true)
      if (recoveryErrors.length) {
        setError(`Some publication checks need attention: ${recoveryErrors.join('; ')}.`)
        return
      }
      if (batch.some((change) => change.recovery) && refreshed.changes.length) {
        setNotice(
          'Publication status checked. Review and confirm the remaining changes separately.',
        )
      } else if (refreshed.changes.length) {
        const [sent] = batch
        if (
          scope === 'workout' &&
          !superseded &&
          !refreshed.changes.some((change) => change.workoutId === sent.workoutId)
        ) {
          setNotice(
            sent.operation === 'CANCEL'
              ? 'Workout removed from Intervals.icu.'
              : 'Workout published to Intervals.icu.',
          )
        } else {
          setNotice('Some changes remain pending. Review the refreshed list before continuing.')
        }
      } else if (!superseded) {
        setReviewOpen(false)
        setReceipts([])
        toast(
          'success',
          assessment ? 'Assessment published to Intervals.icu.' : 'Changes saved to Intervals.icu.',
          'workout-publication',
        )
      }
    } catch {
      setError(
        `Publication stopped after ${completed} of ${batch.length} changes. Review the refreshed changes before retrying; your approved plan is preserved.`,
      )
      await refreshAfterAction()
    } finally {
      setProgress(undefined)
      setPending(false)
      busy.current = false
      onChanged?.()
    }
  }

  async function sendWithPaceConsent(confirmation: PaceConfirmation) {
    if (busy.current) return
    const current = preview?.changes.find((entry) => entry.workoutId === confirmation.workoutId)
    if (!current || JSON.stringify(current.after) !== JSON.stringify(confirmation.after)) {
      setPaceConfirmation(undefined)
      setError('This workout changed during review. Review the updated batch before publishing.')
      setReviewOpen(true)
      return
    }

    busy.current = true
    setPending(true)
    setError('')
    try {
      if (beforeReview) {
        const prepared = await beforeReview({ recoveryOnly: false })
        if (!prepared.success) {
          setPaceConfirmation(undefined)
          setReviewOpen(false)
          setError(prepared.error)
          return
        }
      }
      const result = await onSend({
        planId,
        expectedRevisionId: revisionId,
        workoutId: confirmation.workoutId,
        reviewToken: confirmation.reviewToken,
        confirm: true,
        paceConsent: confirmation.consent,
      })
      if (result.success) {
        recordReceipt(current, result.value)
        if (result.value.status !== 'SUCCESS' && !isStalePublication(result.value)) {
          setError(
            `${current.after.definition.name}: ${publicationStatusLabel(result.value.status, result.value.operation)}. Review the current status before retrying.`,
          )
        }
        const refreshed = await refreshAfterAction({ returnToReview: false })
        setPaceConfirmation(undefined)
        if (refreshed) setReviewOpen(assessment || refreshed.changes.length > 0)
        if (
          refreshed?.changes.length &&
          (result.value.status === 'SUCCESS' || isStalePublication(result.value))
        ) {
          setNotice(
            'Pace settings were approved for this workout. Review and confirm any remaining changes separately.',
          )
        } else if (refreshed && result.value.status === 'SUCCESS') {
          setReviewOpen(false)
          setReceipts([])
          toast(
            'success',
            assessment
              ? 'Assessment published to Intervals.icu.'
              : 'Changes saved to Intervals.icu.',
            'workout-publication',
          )
        }
        return
      }
      if (result.paceConfirmation) {
        const refreshed = await onPreview({ planId, expectedRevisionId: revisionId })
        const next = refreshed.success
          ? refreshed.value.changes.find((entry) => entry.workoutId === confirmation.workoutId)
          : undefined
        if (
          refreshed.success &&
          next &&
          JSON.stringify(next.after) === JSON.stringify(current.after)
        ) {
          setPreview(refreshed.value)
          setPaceConfirmation({
            workoutId: next.workoutId,
            reviewToken: next.reviewToken,
            after: next.after,
            consent: result.paceConfirmation,
          })
          return
        }
        if (!refreshed.success) setError(refreshed.error)
        else {
          setPaceConfirmation(undefined)
          setError(
            'This workout changed during review. Review the refreshed batch before publishing.',
          )
          setReviewOpen(true)
        }
        return
      }
      setError(result.error)
      const refreshed = await refreshAfterAction({ returnToReview: false })
      setPaceConfirmation(undefined)
      if (refreshed) setReviewOpen(assessment || refreshed.changes.length > 0)
    } catch {
      setPaceConfirmation(undefined)
      setError('Publication could not be checked. Review the changes again before retrying.')
      setReviewOpen(false)
    } finally {
      setPending(false)
      busy.current = false
      onChanged?.()
    }
  }

  const changes = preview?.changes ?? []
  const canReview = assessment || !preview || changes.length > 0
  const reviewedStatus = preview ? planPublicationStatus(preview) : undefined
  const status = reviewedStatus ?? (fallbackStatus && overviewPublicationStatus(fallbackStatus))
  useEffect(() => {
    onStatusChange?.(reviewedStatus)
  }, [onStatusChange, reviewedStatus])
  const batch = recoveryBatch(changes)
  const recoveriesFirst = changes.some((change) => change.recovery)
  const otherChanges = changes.filter((change) => !change.recovery)
  const assessmentPast =
    assessment && preview?.workouts.some((workout) => workout.unavailableReason === 'PAST')
  const missingSettings = paceConfirmation?.consent.fields
    .map(
      (field) =>
        ({
          threshold_pace: 'Run threshold pace (5:00 /km delivery reference)',
          pace_zones: 'default Run pace zone boundaries',
          pace_zone_names: 'default Run pace zone names',
        })[field],
    )
    .join(', ')

  return (
    <div className={styles.publicationControl}>
      {((showStatus && status) || canReview) && (
        <div className={styles.publicationRow}>
          {showStatus && status && <PublicationStatusBadge status={status} />}
          {canReview &&
            (disconnected ? (
              <ButtonLink href="/settings#connections-heading" variant="secondary">
                Connect Intervals.icu
              </ButtonLink>
            ) : (
              <Button
                variant={primaryAction ? 'primary' : 'secondary'}
                loading={pending && !reviewOpen && !paceConfirmation}
                disabled={pending}
                aria-haspopup="dialog"
                aria-expanded={reviewOpen || undefined}
                onClick={() => void review()}
              >
                <Upload size={18} strokeWidth={2} aria-hidden="true" focusable="false" />{' '}
                {preview
                  ? reviewedStatus === 'Retry needed'
                    ? 'Retry failed'
                    : preview.workouts.some(
                          (workout) =>
                            workout.status === 'SUCCESS' &&
                            workout.operation !== 'CANCEL' &&
                            !workout.cancelled &&
                            !workout.fromEarlierRevision,
                        )
                      ? 'Review changes'
                      : assessment
                        ? 'Publish workout'
                        : 'Publish workouts'
                  : fallbackStatus
                    ? fallbackStatus === 'attention'
                      ? 'Retry failed'
                      : fallbackStatus === 'unsent'
                        ? 'Publish workouts'
                        : 'Review changes'
                    : 'Review & publish'}
              </Button>
            ))}
        </div>
      )}

      {error && !reviewOpen && (
        <p role="alert" className={styles.publicationError}>
          {error}
        </p>
      )}
      {notice && !reviewOpen && <p role="status">{notice}</p>}
      {!!receipts.length && !assessment && (
        <details className={styles.publicationResults}>
          <summary>
            Recent Intervals.icu results ({receipts.length}) ·{' '}
            {receipts.filter((receipt) => receipt.status === 'SUCCESS').length} confirmed ·{' '}
            {
              receipts.filter(
                (receipt) => receipt.status === 'FAILED' && !isStalePublication(receipt),
              ).length
            }{' '}
            need attention
          </summary>
          <ul>
            {receipts.map((receipt) => (
              <li key={receipt.id}>
                <strong>{receipt.workoutName}</strong> ·{' '}
                {formatLocalDate(receipt.scheduledDate, locale)} —{' '}
                {receipt.recoveryOnly && isStalePublication(receipt)
                  ? 'Previous publication reconciled; the protected workout was not sent again.'
                  : publicationStatusLabel(receipt.status, receipt.operation)}
                {receipt.errorCode &&
                !(receipt.status === 'SUCCESS' && receipt.errorCode === 'EXPORT_UNVERIFIED')
                  ? ` · ${publicationErrorCopy(receipt.errorCode)}`
                  : ''}
              </li>
            ))}
          </ul>
        </details>
      )}

      <Dialog
        open={reviewOpen}
        title={assessment ? 'Publish assessment' : 'Publish to Intervals.icu'}
        description={!assessment && changes.length ? summarizedChanges(changes) : undefined}
        size={assessment ? 'default' : 'wide'}
        scroll="body"
        onClose={closeReview}
        pending={pending}
        actions={
          <>
            {assessmentPast && !batch.length && onChooseDate ? (
              <Button
                disabled={pending}
                onClick={() => {
                  if (busy.current) return
                  closeReview()
                  onChooseDate()
                }}
              >
                Change date
              </Button>
            ) : (
              <Button variant="secondary" disabled={pending} onClick={closeReview}>
                {batch.length ? 'Cancel' : 'Done'}
              </Button>
            )}
            {!!batch.length && (
              <Button
                disabled={pending}
                loading={pending && !progress?.workoutId}
                onClick={() => void sendReviewedChanges(batch)}
              >
                {recoveriesFirst
                  ? 'Check publication status'
                  : assessment
                    ? 'Publish assessment'
                    : `Publish ${batch.length} ${batch.length === 1 ? 'change' : 'changes'}`}
              </Button>
            )}
            {recoveryAttempted && recoveriesFirst && !!otherChanges.length && (
              <Button disabled={pending} onClick={() => void sendReviewedChanges(otherChanges)}>
                Publish {otherChanges.length} other{' '}
                {otherChanges.length === 1 ? 'change' : 'changes'}
              </Button>
            )}
          </>
        }
      >
        {preview && (
          <div className={styles.publicationReview} ref={reviewContent} tabIndex={-1}>
            {error && (
              <p role="alert" className={styles.publicationError}>
                {error}
              </p>
            )}
            {notice && <p role="status">{notice}</p>}
            {!!receipts.length && !assessment && !notice && !progress && (
              <p role="status">
                {receipts.filter((receipt) => receipt.status === 'SUCCESS').length} confirmed ·{' '}
                {
                  receipts.filter(
                    (receipt) => receipt.status === 'FAILED' && !isStalePublication(receipt),
                  ).length
                }{' '}
                need attention
              </p>
            )}
            {progress && (
              <p role="status">
                {progress.index < progress.total
                  ? `${progress.checking ? 'Checking' : 'Publishing'} ${progress.name} (${progress.index + 1} of ${progress.total})…`
                  : `Recorded ${progress.index} of ${progress.total} changes. Refreshing the review…`}
              </p>
            )}
            {recoveriesFirst && (
              <p>Publication status needs checking before changes can be published.</p>
            )}
            {assessment && !changes.length && !notice && (
              <p>
                {assessmentPast
                  ? 'This assessment is scheduled for a past date. Choose today or a later date to publish it.'
                  : preview.workouts.some(
                        (workout) =>
                          workout.status === 'SUCCESS' &&
                          workout.operation !== 'CANCEL' &&
                          !workout.cancelled &&
                          !workout.fromEarlierRevision,
                      )
                    ? 'This assessment is already published to Intervals.icu.'
                    : 'This assessment cannot be published right now. Check its status and try again.'}
              </p>
            )}
            {!!changes.length && assessment && (
              <ul className={styles.publicationList} aria-label="Proposed publication changes">
                {changes.map((change) => (
                  <li className={styles.day} key={change.workoutId}>
                    <strong>
                      {formatLocalDate(change.after.scheduledDate, locale)} ·{' '}
                      {change.after.definition.name.replace(/^Optional easy\b/i, 'Easy')}
                    </strong>
                    {change.operation !== 'CREATE' && (
                      <p>{changeSummary(change, locale) || 'Remove from Intervals.icu'}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!!changes.length && !assessment && (
              <PublicationChanges
                changes={changes}
                locale={locale}
                disabled={pending}
                checkingFirst={recoveriesFirst && !recoveryAttempted}
                activeWorkoutId={progress?.workoutId}
                onPublish={(change) => void sendReviewedChanges([change], 'workout')}
              />
            )}
          </div>
        )}
      </Dialog>

      {paceConfirmation && (
        <ConfirmDialog
          open
          title="Allow missing Run pace settings?"
          description={`${intervalsPaceConsentDescription} Missing fields: ${missingSettings}.`}
          confirmText="Allow changes and publish"
          pending={pending}
          onClose={() => {
            if (busy.current) return
            setPaceConfirmation(undefined)
            setReviewOpen(true)
          }}
          onConfirm={() => void sendWithPaceConsent(paceConfirmation)}
        />
      )}
    </div>
  )
}
