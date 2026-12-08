'use client'

import { useRef, useState } from 'react'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import {
  intervalsPaceConsentDescription,
  type IntervalsPaceConsent,
} from '@/lib/intervals-pace-consent'
import { intervalsPaceMessages } from '@/lib/intervals-pace-status'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { Upload } from 'lucide-react'
import type { RevisionPublicationPreview } from '@/lib/plan-publication'
import {
  intervalsDownstreamGuidance,
  publicationStatusLabels,
  type PublicationSummary,
} from '@/lib/workout-publication'
import { RefreshChanges } from './new/plan-review'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import styles from './new/plan-wizard.module.scss'

function publicationErrorCopy(code: string) {
  return (
    Object.entries(intervalsPaceMessages).find(([known]) => known === code)?.[1] ??
    code.replaceAll('_', ' ')
  )
}

type Result<T> =
  | { success: true; value: T }
  | { success: false; error: string; paceConfirmation?: IntervalsPaceConsent }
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
export function RevisionPublication({
  planId,
  revisionId,
  onPreview,
  onSend,
}: PublicationActions & { planId: string; revisionId: string }) {
  const locale = useBrowserLocale()
  const [preview, setPreview] = useState<RevisionPublicationPreview>()
  const [confirmed, setConfirmed] = useState<string[]>([])
  const [receipts, setReceipts] = useState<(PublicationSummary & { recoveryOnly?: true })[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [paceConfirmation, setPaceConfirmation] = useState<{
    workoutId: string
    consent: IntervalsPaceConsent
  }>()
  const busy = useRef(false)
  async function review() {
    const result = await onPreview({ planId, expectedRevisionId: revisionId })
    setConfirmed([])
    setPreview(result.success ? result.value : undefined)
    if (!result.success) setError(result.error)
  }
  async function act(workoutId?: string, paceConsent?: IntervalsPaceConsent) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    try {
      if (workoutId) {
        const change = preview?.changes.find((entry) => entry.workoutId === workoutId)
        if (!change || !confirmed.includes(change.reviewToken)) return
        const result = await onSend({
          planId,
          expectedRevisionId: revisionId,
          workoutId,
          reviewToken: change.reviewToken,
          confirm: true,
          ...(paceConsent ? { paceConsent } : {}),
        })
        setConfirmed([])
        if (!result.success) {
          if (result.paceConfirmation) {
            // Dispatch saved a truthful failed receipt without writing a workout.
            // Refresh the outbox baseline/token before offering its explicit retry.
            const refreshed = await onPreview({ planId, expectedRevisionId: revisionId })
            const next = refreshed.success
              ? refreshed.value.changes.find((entry) => entry.workoutId === workoutId)
              : undefined
            if (
              refreshed.success &&
              next &&
              JSON.stringify(next.after) === JSON.stringify(change.after)
            ) {
              setPreview(refreshed.value)
              setConfirmed([next.reviewToken])
              setPaceConfirmation({ workoutId, consent: result.paceConfirmation })
              return
            }
          }
          setError(result.error)
          setPaceConfirmation(undefined)
          setPreview(undefined)
          return
        }
        setReceipts((previous) => [
          ...previous.filter((entry) => entry.localWorkoutId !== workoutId),
          { ...result.value, ...(change.recoveryOnly ? { recoveryOnly: true as const } : {}) },
        ])
        setPaceConfirmation(undefined)
      }
      await review()
    } catch {
      setPaceConfirmation(undefined)
      setError(
        'Publication could not be checked. Review the changes again before retrying. Your approved plan is preserved.',
      )
      setPreview(undefined)
      setConfirmed([])
    } finally {
      setPending(false)
      busy.current = false
    }
  }
  return (
    <Card className={styles.stack}>
      {paceConfirmation && (
        <ConfirmDialog
          open
          title="Allow missing Run pace settings?"
          description={`${intervalsPaceConsentDescription} Missing fields: ${paceConfirmation.consent.fields.map((field) => ({ threshold_pace: 'Run threshold pace (5:00 /km delivery reference)', pace_zones: 'default Run pace zone boundaries', pace_zone_names: 'default Run pace zone names' })[field]).join(', ')}.`}
          confirmText="Allow changes and publish"
          pending={pending}
          onClose={() => {
            setPaceConfirmation(undefined)
            setConfirmed([])
          }}
          onConfirm={() => void act(paceConfirmation.workoutId, paceConfirmation.consent)}
        />
      )}
      <SectionHeading icon={Upload} title="Separate Intervals.icu publication" />
      <p>
        Review each proposed remote change before confirming it. Before shows the last confirmed
        publication, retained separately from pending changes. This preview does not read the live
        remote calendar. The outbox rechecks remote state when sending.
      </p>
      <p>
        {intervalsDownstreamGuidance}{' '}
        <a href="https://intervals.icu/settings" target="_blank" rel="noopener noreferrer">
          Open Intervals.icu settings
        </a>
      </p>
      <div className={styles.actions}>
        <ButtonLink href="/settings" variant="secondary" disabled={pending}>
          Manage Intervals.icu connection
        </ButtonLink>
        <Button variant="secondary" loading={pending} onClick={() => void act()}>
          Review Intervals.icu changes
        </Button>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {receipts.map((receipt) => (
        <p role="status" key={receipt.id}>
          {receipt.recoveryOnly && receipt.status === 'SUPERSEDED'
            ? 'Previous publication reconciled; the protected workout was not sent again. Garmin Connect and watch delivery remain unverified.'
            : publicationStatusLabels[receipt.status]}
          {receipt.errorCode ? ` · ${publicationErrorCopy(receipt.errorCode)}` : ''}
        </p>
      ))}
      {preview && (
        <section className={styles.stack} aria-label="Saved publication status">
          <h3>Saved publication status</h3>
          <p>
            These statuses are saved locally; they do not check the live Intervals.icu calendar.
            Queued and failed changes require a separate confirmation below to send or retry.
          </p>
          {preview.workouts.map((workout) => (
            <div className={styles.day} key={workout.workoutId}>
              <h4>{workout.name}</h4>
              <p>Approved local date: {formatLocalDate(workout.scheduledDate, locale)}</p>
              <p>
                {workout.status
                  ? publicationStatusLabels[workout.status]
                  : workout.cancelled
                    ? 'Cancelled locally · no publication recorded'
                    : 'Approved locally · no publication recorded'}
                {workout.errorCode ? ` · ${publicationErrorCopy(workout.errorCode)}` : ''}
              </p>
              {workout.fromEarlierRevision && (
                <p>
                  This status belongs to an earlier saved version. It does not confirm publication
                  of the current version.
                </p>
              )}
            </div>
          ))}
        </section>
      )}
      {preview && !preview.changes.length && (
        <p>No pending changes to publish for editable future workouts.</p>
      )}
      {preview?.changes.map((change) => (
        <section className={styles.day} key={change.workoutId}>
          <h3>
            {change.operation} · {change.after.definition.name}
          </h3>
          {change.recovery && (
            <p>
              {change.recoveryOnly
                ? 'This workout is past, completed or locked. Only the earlier publication can be reconciled; its prescription will not be sent again.'
                : 'An earlier publication needs reconciliation before this change can be queued. Confirm a recovery check first, then review the resulting pending change separately.'}
            </p>
          )}
          {change.status && <p>Previous outbox status: {publicationStatusLabels[change.status]}</p>}
          {change.baselineStatus === 'confirmed' && (
            <p>Before: last confirmed publication. After: proposed approved schedule.</p>
          )}
          {change.baselineStatus === 'not_published' && (
            <p>No earlier publication is recorded for this workout.</p>
          )}
          {change.baselineStatus === 'unknown' && (
            <p role="status">
              The previous confirmed schedule is unknown. The pending intent is not evidence of the
              remote schedule.
            </p>
          )}
          {change.remoteStateUncertain && (
            <p role="status">
              The remote outcome is uncertain. An earlier write may already have taken effect; the
              last confirmed schedule is a historical reference only.
            </p>
          )}
          <RefreshChanges changes={[change]} proposedLabel="After" />
          <label className={styles.choice}>
            <input
              type="checkbox"
              disabled={pending}
              checked={confirmed.includes(change.reviewToken)}
              onChange={(event) =>
                setConfirmed((previous) =>
                  event.target.checked
                    ? [...previous, change.reviewToken]
                    : previous.filter((token) => token !== change.reviewToken),
                )
              }
            />
            I reviewed and confirm this{' '}
            {change.recovery ? 'recovery check' : change.operation.toLowerCase()} in Intervals.icu
            for {change.after.definition.name}.
          </label>
          <Button
            disabled={!confirmed.includes(change.reviewToken)}
            loading={pending}
            onClick={() => void act(change.workoutId)}
          >
            Confirm {change.recovery ? 'recovery check' : change.operation.toLowerCase()} in
            Intervals.icu
          </Button>
        </section>
      ))}
    </Card>
  )
}
