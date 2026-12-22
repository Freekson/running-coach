'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { RefreshCw } from 'lucide-react'
import { Button, ButtonLink } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { runDashboardGarminSync } from '@/app/(auth)/(app)/dashboard/garmin-sync-session'
import type { IncrementalSyncSnapshot } from '@/lib/garmin-incremental-sync'
import styles from './assessment.module.scss'

export function AssessmentGarminSync({
  initial,
  hasActivities,
}: {
  initial: IncrementalSyncSnapshot | null
  hasActivities: boolean
}) {
  const router = useRouter()
  const toast = useToast()
  const [override, setOverride] = useState<{
    initial: IncrementalSyncSnapshot | null
    value: IncrementalSyncSnapshot
  } | null>(null)
  const snapshot = override?.initial === initial ? override.value : initial
  const [pending, setPending] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [error, setError] = useState('')
  const session = useRef<AbortController | null>(null)
  const activity = snapshot?.streams.find((stream) => stream.streamId === 'activities')
  const needsImport =
    snapshot?.connection === 'connected' && activity?.reason === 'INITIAL_IMPORT_REQUIRED'

  useEffect(() => () => session.current?.abort(), [])

  function openImport() {
    toast(
      'info',
      'Import your Garmin activities in Settings before syncing.',
      'assessment-garmin-import',
    )
    router.push('/settings#garmin-data-import-heading')
  }

  async function sync() {
    if (session.current) return
    if (needsImport) {
      openImport()
      return
    }
    const controller = new AbortController()
    let navigatingToImport = false
    session.current = controller
    setPending(true)
    setWaiting(false)
    setCompleted(false)
    setError('')
    try {
      const result = await runDashboardGarminSync({
        signal: controller.signal,
        target: 'activities',
        onState: (value) => setOverride({ initial, value }),
        onProgress: (progress) => setWaiting(!!progress.waitingUntil),
      })
      if (controller.signal.aborted) return
      const synced = result.streams.find((stream) => stream.streamId === 'activities')
      if (result.connection !== 'connected' || synced?.reason === 'CONNECTION_ERROR') {
        setError('Check your Garmin connection in Settings before syncing.')
      } else if (synced?.reason === 'INITIAL_IMPORT_REQUIRED') {
        navigatingToImport = true
        openImport()
      } else if (synced?.status === 'completed') {
        setCompleted(true)
      } else if (synced?.status === 'rate_limited' || synced?.reason === 'BACKOFF') {
        setError('Garmin asked us to pause. Try syncing again later.')
      } else {
        setError('Activity sync did not finish. Try again.')
      }
    } catch {
      if (!controller.signal.aborted) setError('Activity sync could not finish. Try again.')
    } finally {
      if (session.current === controller) session.current = null
      if (!controller.signal.aborted) {
        setPending(false)
        setWaiting(false)
        // Refresh even after partial work so newly saved activities become selectable.
        if (!navigatingToImport) router.refresh()
      }
    }
  }

  const needsConnection =
    snapshot &&
    (snapshot.connection !== 'connected' ||
      activity?.reason === 'CONNECTION_ERROR' ||
      activity?.reason === 'NOT_CONNECTED')

  return (
    <div className={styles.garminSyncControl}>
      {needsConnection ? (
        <ButtonLink href="/settings#connections-heading" variant="secondary">
          {snapshot.connection === 'disconnected' ? 'Connect Garmin' : 'Check Garmin settings'}
        </ButtonLink>
      ) : (
        <Button variant="secondary" onClick={() => void sync()} loading={pending}>
          {!pending && <RefreshCw size={18} strokeWidth={2} aria-hidden="true" focusable="false" />}
          {pending
            ? waiting
              ? 'Waiting to retry…'
              : 'Syncing activities…'
            : 'Sync Garmin activities'}
        </Button>
      )}
      {needsConnection && !error && (
        <p role="status">
          {snapshot.connection === 'disconnected'
            ? 'Connect Garmin before syncing activities.'
            : 'Check your Garmin connection before syncing.'}
        </p>
      )}
      {pending && (
        <p role="status">
          {waiting ? 'Waiting to continue syncing.' : 'Syncing Garmin activities.'}
        </p>
      )}
      {completed && !pending && !needsConnection && !needsImport && (
        <p role="status">
          {hasActivities
            ? 'Activities synced. Choose your run below.'
            : 'Activities synced. No eligible runs found yet.'}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
