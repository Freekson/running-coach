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
import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import type { WorkoutNode } from '@/schemas/workout-definition.v1'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import {
  isStalePublication,
  publicationStatusLabel,
  type PublicationSummary,
} from '@/lib/workout-publication'
import styles from './new/plan-wizard.module.scss'

function publicationErrorCopy(code: string) {
  if (code === 'OBSOLETE_BASELINE_VERIFIED') return 'Previous publication checked'
  if (code === 'OBSOLETE_INTENT') return 'Workout changed; review the current plan'
  return (
    Object.entries(intervalsPaceMessages).find(([known]) => known === code)?.[1] ??
    code.replaceAll('_', ' ')
  )
}

const publicationUnavailableCopy = {
  COMPLETED: 'Completed',
  LOCKED: 'Locked',
  PAST: 'Scheduled day has passed',
} as const

const operationLabels = {
  CREATE: 'Add',
  UPDATE: 'Update',
  RESCHEDULE: 'Reschedule',
  CANCEL: 'Remove',
} as const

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
  const counts = new Map<Change['operation'], number>()
  for (const change of changes) {
    counts.set(change.operation, (counts.get(change.operation) ?? 0) + 1)
  }
  return (['CREATE', 'UPDATE', 'RESCHEDULE', 'CANCEL'] as const)
    .filter((operation) => counts.has(operation))
    .map((operation) => {
      const label = operationLabels[operation].toLowerCase()
      const count = counts.get(operation) ?? 0
      return `${count} ${label}${count === 1 ? '' : 's'}`
    })
    .join(' · ')
}

export type PublicationStatus =
  | 'Publication status needs checking'
  | 'Retry needed'
  | 'Publication pending'
  | 'Changes pending'
  | 'Partially published'
  | 'Published to Intervals.icu'
  | 'Publication in progress'
  | 'Not published'

export function overviewPublicationStatus(
  status: 'unsent' | 'sent' | 'partial' | 'attention',
): PublicationStatus {
  const labels: Record<'unsent' | 'sent' | 'partial' | 'attention', PublicationStatus> = {
    unsent: 'Not published',
    sent: 'Published to Intervals.icu',
    partial: 'Publication in progress',
    attention: 'Retry needed',
  }
  return labels[status]
}

export function PublicationStatusBadge({ status }: { status: PublicationStatus }) {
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

function publicationState(preview: RevisionPublicationPreview): PublicationStatus {
  const workouts = preview.workouts.filter(
    (workout) => !workout.cancelled && !workout.unavailableReason,
  )
  if (preview.changes.some((change) => change.recovery)) return 'Publication status needs checking'
  if (preview.changes.some((change) => change.status === 'FAILED')) return 'Retry needed'
  if (preview.changes.some((change) => change.status === 'PENDING' || change.status === 'RUNNING'))
    return 'Publication pending'
  const published = workouts.filter(
    (workout) =>
      workout.status === 'SUCCESS' &&
      workout.operation !== 'CANCEL' &&
      !workout.fromEarlierRevision,
  ).length
  if (preview.changes.some((change) => change.operation !== 'CREATE')) return 'Changes pending'
  if (published && published < workouts.length) return 'Partially published'
  if (published && preview.changes.length) return 'Changes pending'
  if (published) return 'Published to Intervals.icu'
  return 'Not published'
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
  if (change.operation === 'CREATE') return 'Add to Intervals.icu'
  if (change.operation === 'CANCEL') return 'Remove from Intervals.icu'
  if (!change.before || change.baselineStatus !== 'confirmed')
    return 'Previously published workout is unknown. Review the current workout before publishing.'
  const { before, after } = change
  const parts: string[] = []
  if (before.scheduledDate !== after.scheduledDate)
    parts.push(`Rescheduled from ${formatLocalDate(before.scheduledDate, locale)}`)
  if (before.definition.name !== after.definition.name)
    parts.push(`Renamed from ${before.definition.name}`)
  if (before.definition.sport !== after.definition.sport)
    parts.push(
      `Sport changed from ${before.definition.sport.toLowerCase()} to ${after.definition.sport.toLowerCase()}`,
    )
  if (JSON.stringify(before.definition.steps) !== JSON.stringify(after.definition.steps)) {
    const previous = stepFields(before.definition.steps)
    const proposed = stepFields(after.definition.steps)
    if (JSON.stringify(previous.durations) !== JSON.stringify(proposed.durations))
      parts.push('Duration or distance changed')
    if (JSON.stringify(previous.targets) !== JSON.stringify(proposed.targets))
      parts.push('Targets changed')
    parts.push('Workout steps changed')
  }
  if (before.timezone !== after.timezone) parts.push('Time zone changed')
  return parts.join(' · ') || 'Workout changed'
}

export function RevisionPublication({
  planId,
  revisionId,
  onPreview,
  onSend,
  initialPreview,
  disconnected = false,
  workoutDetailHref,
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
  workoutDetailHref?: string
  primaryAction?: boolean
  assessment?: boolean
  fallbackStatus?: 'unsent' | 'sent' | 'partial' | 'attention'
  onChanged?: () => void
  showStatus?: boolean
  onStatusChange?: (status: PublicationStatus | undefined) => void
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
  }>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [paceConfirmation, setPaceConfirmation] = useState<PaceConfirmation>()
  const [recoveryAttempted, setRecoveryAttempted] = useState(false)
  const busy = useRef(false)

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
      if (!next) return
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

  async function refreshAfterAction() {
    try {
      const next = await loadPreview()
      if (next) setReviewOpen(true)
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

  async function publishBatch(otherChanges = false) {
    if (busy.current || !preview?.changes.length) return
    const batch = otherChanges
      ? preview.changes.filter((change) => !change.recovery)
      : recoveryBatch(preview.changes)
    if (!batch.length) return

    busy.current = true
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
        setNotice('Some changes remain pending. Review the refreshed batch before continuing.')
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
        setPaceConfirmation(undefined)
        if (result.value.status !== 'SUCCESS' && !isStalePublication(result.value)) {
          setError(
            `${current.after.definition.name}: ${publicationStatusLabel(result.value.status, result.value.operation)}. Review the current status before retrying.`,
          )
        }
        const refreshed = await refreshAfterAction()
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
      setPaceConfirmation(undefined)
      setError(result.error)
      await refreshAfterAction()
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
  const status = preview
    ? publicationState(preview)
    : fallbackStatus
      ? overviewPublicationStatus(fallbackStatus)
      : undefined
  useEffect(() => {
    onStatusChange?.(status)
  }, [onStatusChange, status])
  const batch = recoveryBatch(changes)
  const recoveriesFirst = changes.some((change) => change.recovery)
  const unavailable = preview?.workouts.filter((workout) => workout.unavailableReason) ?? []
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
      <div className={styles.publicationRow}>
        {showStatus && status && <PublicationStatusBadge status={status} />}
        {disconnected ? (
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
              ? publicationState(preview) === 'Retry needed'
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
        )}
      </div>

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
        title={assessment ? 'Publish assessment' : 'Review publication'}
        description={
          assessment
            ? undefined
            : changes.length
              ? `${changes.length} pending ${changes.length === 1 ? 'change' : 'changes'} · ${summarizedChanges(changes)}.`
              : 'Check which approved workouts are eligible for publication.'
        }
        size={assessment ? 'default' : 'wide'}
        scroll="body"
        onClose={() => {
          if (!pending) setReviewOpen(false)
        }}
        pending={pending}
        actions={
          <>
            {assessment &&
            !batch.length &&
            unavailable.some((item) => item.unavailableReason === 'PAST') &&
            onChooseDate ? (
              <Button
                disabled={pending}
                onClick={() => {
                  setReviewOpen(false)
                  onChooseDate()
                }}
              >
                Change date
              </Button>
            ) : (
              <Button variant="secondary" disabled={pending} onClick={() => setReviewOpen(false)}>
                {assessment ? (batch.length ? 'Cancel' : 'Done') : 'Close'}
              </Button>
            )}
            {!!batch.length && (
              <Button loading={pending} onClick={() => void publishBatch()}>
                {recoveriesFirst
                  ? 'Check publication status'
                  : assessment
                    ? 'Publish assessment'
                    : `Confirm and publish ${batch.length} ${batch.length === 1 ? 'change' : 'changes'}`}
              </Button>
            )}
            {recoveryAttempted && recoveriesFirst && changes.some((change) => !change.recovery) && (
              <Button disabled={pending} onClick={() => void publishBatch(true)}>
                Confirm and publish {changes.filter((change) => !change.recovery).length} other{' '}
                {changes.filter((change) => !change.recovery).length === 1 ? 'change' : 'changes'}
              </Button>
            )}
          </>
        }
      >
        {preview && (
          <div className={styles.publicationReview}>
            {error && (
              <p role="alert" className={styles.publicationError}>
                {error}
              </p>
            )}
            {notice && <p role="status">{notice}</p>}
            {!!receipts.length && !assessment && (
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
            {!changes.length && (!assessment || !notice) && (
              <p>
                {assessment
                  ? unavailable.some((item) => item.unavailableReason === 'PAST')
                    ? 'This assessment is scheduled for a past date. Choose today or a later date to publish it.'
                    : preview.workouts.some(
                          (workout) =>
                            workout.status === 'SUCCESS' &&
                            workout.operation !== 'CANCEL' &&
                            !workout.cancelled &&
                            !workout.fromEarlierRevision,
                        )
                      ? 'This assessment is already published to Intervals.icu.'
                      : 'This assessment cannot be published right now. Check its status and try again.'
                  : 'No pending publication changes for eligible workouts.'}
              </p>
            )}
            {!!changes.length && (
              <ul className={styles.publicationList} aria-label="Proposed publication changes">
                {changes.map((change) => (
                  <li className={styles.day} key={change.workoutId}>
                    <strong>
                      {formatLocalDate(change.after.scheduledDate, locale)} ·{' '}
                      {assessment
                        ? change.after.definition.name.replace(/^Optional easy\b/i, 'Easy')
                        : change.after.definition.name}
                    </strong>
                    {(!assessment || change.operation !== 'CREATE') && (
                      <p>{changeSummary(change, locale)}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!!changes.length && !assessment && (
              <a
                href={workoutDetailHref ?? `/training/plan/${planId}#saved-plan-schedule`}
                onClick={() => setReviewOpen(false)}
              >
                View workouts in saved schedule
              </a>
            )}
            {!!unavailable.length && !assessment && (
              <details>
                <summary>Unavailable workouts ({unavailable.length})</summary>
                <ul>
                  {unavailable.map((workout) => {
                    const reason = workout.unavailableReason
                    return reason ? (
                      <li key={workout.workoutId}>
                        {workout.name} · {formatLocalDate(workout.scheduledDate, locale)} —{' '}
                        {publicationUnavailableCopy[reason]}
                      </li>
                    ) : null
                  })}
                </ul>
              </details>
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
            setPaceConfirmation(undefined)
            setReviewOpen(true)
          }}
          onConfirm={() => void sendWithPaceConsent(paceConfirmation)}
        />
      )}
    </div>
  )
}
