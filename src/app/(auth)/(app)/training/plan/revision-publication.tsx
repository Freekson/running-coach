'use client'

import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dialog, ConfirmDialog } from '@/components/ui/Dialog'
import { WorkoutSteps } from '@/components/training/TrainingCalendar/workout-steps'
import {
  intervalsPaceConsentDescription,
  type IntervalsPaceConsent,
} from '@/lib/intervals-pace-consent'
import { intervalsPaceMessages } from '@/lib/intervals-pace-status'
import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import { publicationStatusLabels, type PublicationSummary } from '@/lib/workout-publication'
import styles from './new/plan-wizard.module.scss'

function publicationErrorCopy(code: string) {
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
type Receipt = PublicationSummary & { workoutName: string; recoveryOnly?: true }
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

export function RevisionPublication({
  planId,
  revisionId,
  onPreview,
  onSend,
}: PublicationActions & { planId: string; revisionId: string }) {
  const locale = useBrowserLocale()
  const [preview, setPreview] = useState<RevisionPublicationPreview>()
  const [reviewOpen, setReviewOpen] = useState(false)
  const [receipts, setReceipts] = useState<Receipt[]>([])
  const [pending, setPending] = useState(false)
  const [progress, setProgress] = useState<{ name: string; index: number; total: number }>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [paceConfirmation, setPaceConfirmation] = useState<PaceConfirmation>()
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
    try {
      const next = await loadPreview()
      if (next) setReviewOpen(true)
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
        ...(change.recoveryOnly ? { recoveryOnly: true as const } : {}),
      },
    ])
  }

  function recoveryBatch(changes: Change[]) {
    return changes.some((change) => change.recovery)
      ? changes.filter((change) => change.recovery)
      : changes
  }

  async function publishBatch() {
    if (busy.current || !preview?.changes.length) return
    const batch = recoveryBatch(preview.changes)
    if (!batch.length) return

    busy.current = true
    setPending(true)
    setError('')
    setNotice('')
    setReceipts([])
    let completed = 0
    try {
      for (const [index, change] of batch.entries()) {
        setProgress({ name: change.after.definition.name, index, total: batch.length })
        const result = await onSend({
          planId,
          expectedRevisionId: revisionId,
          workoutId: change.workoutId,
          reviewToken: change.reviewToken,
          confirm: true,
        })
        if (!result.success) {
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
        completed += 1
      }

      const refreshed = await refreshAfterAction()
      if (!refreshed) return
      if (batch.some((change) => change.recovery) && refreshed.changes.length) {
        setNotice(
          'Recovery checks are complete. Review and confirm the remaining changes separately.',
        )
      } else if (refreshed.changes.length) {
        setNotice('Some changes remain pending. Review the refreshed batch before continuing.')
      } else {
        setNotice(
          'Batch results were saved. Intervals.icu publication does not verify Garmin watch delivery.',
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
        const refreshed = await refreshAfterAction()
        if (refreshed?.changes.length) {
          setNotice(
            'Pace settings were approved for this workout. Review and confirm any remaining changes separately.',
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
    }
  }

  const changes = preview?.changes ?? []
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
      <Button
        variant="secondary"
        loading={pending && !reviewOpen && !paceConfirmation}
        disabled={pending}
        aria-haspopup="dialog"
        aria-expanded={reviewOpen || undefined}
        onClick={() => void review()}
      >
        <Upload size={18} strokeWidth={2} aria-hidden="true" focusable="false" /> Review &amp;
        publish
      </Button>

      {error && (
        <p role="alert" className={styles.publicationError}>
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!!receipts.length && (
        <details className={styles.publicationResults}>
          <summary>Recent Intervals.icu results ({receipts.length})</summary>
          <ul>
            {receipts.map((receipt) => (
              <li key={receipt.id}>
                <strong>{receipt.workoutName}</strong> —{' '}
                {receipt.recoveryOnly && receipt.status === 'SUPERSEDED'
                  ? 'Previous publication reconciled; the protected workout was not sent again.'
                  : publicationStatusLabels[receipt.status]}
                {receipt.errorCode ? ` · ${publicationErrorCopy(receipt.errorCode)}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}

      <Dialog
        open={reviewOpen}
        title="Review Intervals.icu changes"
        description={
          changes.length
            ? `${changes.length} pending ${changes.length === 1 ? 'change' : 'changes'} · ${summarizedChanges(changes)}.`
            : 'Check which approved workouts are eligible for publication.'
        }
        size="wide"
        scroll="body"
        onClose={() => {
          if (!pending) setReviewOpen(false)
        }}
        pending={pending}
        actions={
          <>
            <Button variant="secondary" disabled={pending} onClick={() => setReviewOpen(false)}>
              Close
            </Button>
            {!!batch.length && (
              <Button loading={pending} onClick={() => void publishBatch()}>
                {recoveriesFirst
                  ? `Confirm and reconcile ${batch.length} ${batch.length === 1 ? 'recovery check' : 'recovery checks'}`
                  : `Confirm and publish ${batch.length} ${batch.length === 1 ? 'change' : 'changes'}`}
              </Button>
            )}
          </>
        }
      >
        {preview && (
          <div className={styles.publicationReview}>
            {progress && (
              <p role="status">
                {progress.index < progress.total
                  ? `Publishing ${progress.name} (${progress.index + 1} of ${progress.total})…`
                  : `Recorded ${progress.index} of ${progress.total} changes. Refreshing the review…`}
              </p>
            )}
            {recoveriesFirst && (
              <p>
                An earlier publication needs reconciliation. This confirmation covers {batch.length}{' '}
                recovery {batch.length === 1 ? 'check' : 'checks'}; other pending changes will need
                a separate review and confirmation.
              </p>
            )}
            {!changes.length && <p>No pending publication changes for eligible workouts.</p>}
            {!!changes.length && (
              <ul className={styles.publicationList} aria-label="Proposed publication changes">
                {changes.map((change) => (
                  <li className={styles.day} key={change.workoutId}>
                    <h3>
                      {operationLabels[change.operation]} · {change.after.definition.name}
                    </h3>
                    {change.before && change.baselineStatus === 'confirmed' && (
                      <p>
                        Before: {change.before.definition.name} ·{' '}
                        {formatLocalDate(change.before.scheduledDate, locale)} ·{' '}
                        {change.before.definition.sport.toLowerCase()}
                      </p>
                    )}
                    <p>
                      Proposed: {formatLocalDate(change.after.scheduledDate, locale)} ·{' '}
                      {change.after.definition.sport.toLowerCase()}
                      {change.after.cancelled ? ' · canceled in the plan' : ''}
                    </p>
                    {change.baselineStatus === 'not_published' && (
                      <p>No earlier publication is recorded for this workout.</p>
                    )}
                    {change.baselineStatus === 'unknown' && (
                      <p role="status">
                        The previous confirmed schedule is unknown; the pending intent does not
                        establish the remote schedule.
                      </p>
                    )}
                    {change.remoteStateUncertain && (
                      <p role="status">
                        An earlier write may already have taken effect. The last confirmed schedule
                        is a historical reference only.
                      </p>
                    )}
                    {change.recovery && (
                      <p>
                        {change.recoveryOnly
                          ? 'This workout is completed, locked or past. Only its earlier publication can be reconciled; this prescription will not be sent again.'
                          : 'Reconcile the earlier publication before this change can be queued.'}
                      </p>
                    )}
                    {change.status && (
                      <p>Previous outbox status: {publicationStatusLabels[change.status]}</p>
                    )}
                    <details>
                      <summary>Review workout steps</summary>
                      <div className={styles.publicationSteps}>
                        {change.before && change.baselineStatus === 'confirmed' && (
                          <section>
                            <h4>Before</h4>
                            <WorkoutSteps nodes={change.before.definition.steps} />
                          </section>
                        )}
                        <section>
                          <h4>Proposed</h4>
                          <WorkoutSteps nodes={change.after.definition.steps} />
                        </section>
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            )}
            {!!unavailable.length && (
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
