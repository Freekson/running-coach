'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  CalendarArrowUp,
  CircleCheck,
  CircleMinus,
  Clock3,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { CredentialDialog } from '@/components/ui/CredentialDialog'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { useToast } from '@/components/ui/Toast'
import {
  providerConnectionStatusSchema,
  type ProviderConnectionStatus,
} from '@/lib/provider-connection-status'
import styles from './provider-credentials.module.scss'
import helpStyles from './intervals-connection.module.scss'

const endpoint = '/api/integrations/intervals'
const validationTtlMs = 5 * 60_000
const disconnected: ProviderConnectionStatus = {
  provider: 'INTERVALS',
  status: 'DISCONNECTED',
  createdAt: null,
  updatedAt: null,
}

async function errorMessage(response: Response) {
  if (response.status === 401) return 'Your session expired. Sign in again.'
  if (response.status === 403) return 'The request was blocked. Refresh the page and try again.'
  if (response.status === 400) return 'Enter a valid API key without spaces (8-2048 characters).'
  if (response.status === 413) return 'The API key is too long.'
  if (response.status === 422)
    return 'Intervals.icu rejected this key. It may be invalid or revoked. Replace it with a key from your own account.'
  if (response.status === 429) return 'Intervals.icu is rate limiting requests. Try again later.'
  try {
    const body: unknown = await response.json()
    if (body && typeof body === 'object' && 'code' in body) {
      if (body.code === 'KEY_STORAGE_UNCONFIGURED')
        return 'Key storage is not configured. Contact the site administrator.'
      if (body.code === 'CONNECTION_CHANGED')
        return 'Your connection changed while this key was being checked. Refresh the page and try again.'
    }
  } catch {
    /* Only known safe messages are displayed. */
  }
  if (response.status === 409)
    return 'Your saved Intervals.icu key is missing or unavailable. Replace the key.'
  return 'The connection is temporarily unavailable. Your saved key is preserved. Try again later.'
}

class VerificationError extends Error {
  constructor(
    message: string,
    readonly rejected = false,
  ) {
    super(message)
  }
}
async function checkConnection() {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (!response.ok)
      throw new VerificationError(await errorMessage(response), response.status === 422)
    const status = providerConnectionStatusSchema.parse(await response.json())
    if (status.provider !== 'INTERVALS' || status.status !== 'CONNECTED')
      throw new VerificationError(
        'Calendar access could not be verified. Replace the key or retry.',
      )
    return status
  } catch (error) {
    if (error instanceof VerificationError) throw error
    throw new VerificationError(
      'Unable to check calendar access. Your saved key is preserved. Check your connection and retry.',
    )
  }
}

export function IntervalsConnection({ initial }: { initial?: ProviderConnectionStatus }) {
  const connection = initial?.provider === 'INTERVALS' ? initial : disconnected
  return (
    <IntervalsConnectionPanel
      key={`${connection.status}:${connection.updatedAt}`}
      initial={connection}
    />
  )
}

function IntervalsConnectionPanel({ initial }: { initial: ProviderConnectionStatus }) {
  const router = useRouter()
  const toast = useToast()
  const [connection, setConnection] = useState(initial)
  const [apiKey, setApiKey] = useState('')
  const [keyOpen, setKeyOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [error, setError] = useState('')
  const [fieldError, setFieldError] = useState('')
  // Render the same initial Checking state on the server and during hydration.
  // Freshness is evaluated once in the effect, after hydration has completed.
  const [pending, setPending] = useState<'connect' | 'check' | 'disconnect' | null>(
    initial.status === 'CONNECTED' || initial.status === 'KEY_SAVED' ? 'check' : null,
  )
  const entryCheck = useRef<Promise<ProviderConnectionStatus> | null>(null)
  // One entry check, shared across StrictMode effect replay. No timers, polling,
  // or retries on rerender. Recent verified snapshots skip the provider request.
  useEffect(() => {
    if (initial.status !== 'CONNECTED' && initial.status !== 'KEY_SAVED') return
    let active = true
    entryCheck.current ??= Promise.resolve().then(() => {
      if (
        initial.status === 'CONNECTED' &&
        initial.updatedAt &&
        Date.now() - Date.parse(initial.updatedAt) < validationTtlMs
      )
        return initial
      return checkConnection()
    })
    void entryCheck.current
      .then((status) => {
        if (active) setConnection(status)
      })
      .catch((failure: unknown) => {
        if (active) {
          setError(
            failure instanceof VerificationError
              ? failure.message
              : 'Calendar access could not be checked. Retry when your connection is available.',
          )
          if (failure instanceof VerificationError && failure.rejected)
            setConnection((previous) => ({ ...previous, status: 'ERROR' }))
        }
      })
      .finally(() => {
        if (active) setPending(null)
      })
    return () => {
      active = false
    }
  }, [initial])

  const saved = connection.status !== 'DISCONNECTED'
  const issue =
    Boolean(error) || ['ERROR', 'EXPIRED', 'VERIFICATION_REQUIRED'].includes(connection.status)
  const checking = pending === 'check' || pending === 'connect'
  const connected = !issue && connection.status === 'CONNECTED'
  const label = checking
    ? 'Checking'
    : issue
      ? 'Connection issue'
      : connected
        ? 'Connected'
        : 'Not connected'
  const StatusIcon = checking
    ? Clock3
    : issue
      ? TriangleAlert
      : connected
        ? CircleCheck
        : CircleMinus

  function closeKey() {
    if (pending) return
    setKeyOpen(false)
    setApiKey('')
    setFieldError('')
  }
  async function retry() {
    if (pending) return
    setPending('check')
    setError('')
    try {
      setConnection(await checkConnection())
    } catch (failure) {
      setError(
        failure instanceof VerificationError
          ? failure.message
          : 'Unable to check calendar access. Try again later.',
      )
      if (failure instanceof VerificationError && failure.rejected)
        setConnection((previous) => ({ ...previous, status: 'ERROR' }))
    } finally {
      setPending(null)
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    if (apiKey.length < 8 || apiKey.length > 2048 || !/^[\x21-\x7e]+$/.test(apiKey)) {
      setFieldError('Enter a valid API key without spaces (8-2048 characters).')
      return
    }
    setPending('connect')
    setFieldError('')
    try {
      const response = await fetch(endpoint, {
        method: 'PUT',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey }),
      })
      if (!response.ok) {
        setFieldError(await errorMessage(response))
        return
      }
      const status = providerConnectionStatusSchema.parse(await response.json())
      if (status.provider !== 'INTERVALS' || status.status !== 'CONNECTED')
        throw new Error('Unexpected status')
      setConnection(status)
      setError('')
      setKeyOpen(false)
      setApiKey('')
      toast(
        'success',
        'Intervals.icu calendar access verified. Garmin watch delivery is not verified.',
        'intervals-connection',
      )
      router.refresh()
    } catch {
      // A transport/parse failure can follow a committed save. Never claim rollback.
      const uncertain =
        'The save outcome could not be confirmed. The key may have been saved. Check the current connection before trying another replacement.'
      setApiKey('')
      setFieldError(uncertain)
      setError(uncertain)
      try {
        const response = await fetch(endpoint, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
        })
        if (response.ok) {
          const current = providerConnectionStatusSchema.parse(await response.json())
          if (current.provider === 'INTERVALS') setConnection(current)
        }
      } catch {
        // The status read is optional; an outage must retain the uncertainty message.
      }
    } finally {
      setPending(null)
    }
  }
  async function disconnect() {
    if (pending) return
    setPending('disconnect')
    setError('')
    try {
      const response = await fetch(endpoint, {
        method: 'DELETE',
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!response.ok) {
        setError(await errorMessage(response))
        return
      }
      setConnection(disconnected)
      setRemoveOpen(false)
      toast('success', 'Intervals.icu disconnected from Running Coach.', 'intervals-connection')
      router.refresh()
    } catch {
      setError('Unable to reach the server. Check your connection and try again.')
    } finally {
      setPending(null)
    }
  }

  return (
    <>
      <Card as="section" className={styles.card} aria-label="Intervals.icu workout delivery">
        <div className={styles.provider}>
          <div className={styles.providerIdentity}>
            <SectionHeading
              icon={CalendarArrowUp}
              title="Intervals.icu"
              level={2}
              className={styles.providerHeading}
            />
            <div className={styles.statusLine} role="status">
              <Badge
                tone={checking ? 'neutral' : issue ? 'warning' : connected ? 'success' : 'neutral'}
                className={styles.status}
              >
                <StatusIcon size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                {label}
              </Badge>
            </div>
            <p className={styles.description}>
              Send approved workouts to your Intervals.icu calendar.
              {connected &&
                ' Calendar access only; Garmin forwarding and watch delivery are not verified.'}
            </p>
          </div>
          <div className={styles.actions}>
            <Button
              variant={saved ? 'secondary' : 'primary'}
              disabled={Boolean(pending)}
              onClick={() => {
                setFieldError('')
                setKeyOpen(true)
              }}
            >
              {saved ? (
                <RefreshCw size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
              ) : (
                <Plus size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
              )}
              {saved ? 'Replace key' : 'Connect'}
            </Button>
            {saved && (
              <Button
                variant="secondary"
                className={styles.removeButton}
                disabled={Boolean(pending)}
                onClick={() => setRemoveOpen(true)}
              >
                <Trash2 size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                Disconnect
              </Button>
            )}
            {saved && issue && (
              <Button
                variant="secondary"
                loading={checking}
                disabled={Boolean(pending)}
                onClick={() => void retry()}
              >
                Retry
              </Button>
            )}
          </div>
        </div>
        {error && !removeOpen && (
          <p role="alert" className={helpStyles.error}>
            {error}
          </p>
        )}
        {issue && !error && (
          <p role="alert" className={helpStyles.error}>
            Calendar access needs attention. Replace your key or retry verification.
          </p>
        )}
      </Card>
      {keyOpen && (
        <CredentialDialog
          id="intervals"
          title={saved ? 'Replace Intervals.icu API key' : 'Connect Intervals.icu'}
          description="In your own Intervals.icu Settings, open Developer Settings and generate or copy your personal API key. Paste it below. Calendar access is checked before replacing the saved key."
          helpUrl="https://intervals.icu/settings"
          helpLabel="How to get an Intervals.icu API key"
          privacyNote="Personal keys grant broad access. Stored encrypted; saved keys cannot be viewed again. Connecting does not publish workouts or change fitness settings. Disconnecting does not revoke the key at Intervals.icu."
          submitLabel={saved ? 'Save key' : 'Connect'}
          value={apiKey}
          pending={Boolean(pending)}
          error={fieldError}
          onChange={(value) => {
            setApiKey(value)
            setFieldError('')
          }}
          onClose={closeKey}
          onSubmit={save}
        >
          <details className={helpStyles.guide}>
            <summary>Setup &amp; Garmin delivery</summary>
            <ol>
              <li>
                In Intervals.icu Settings, Connections, Garmin Connect, connect your own Garmin
                account. Enable <strong>Upload planned workouts</strong>, approve upload permissions
                and check sport filters.
              </li>
              <li>
                Explicitly Publish from an approved plan. Publish checks delivery settings and asks
                before adding missing Run threshold pace or zones, which may affect zones and load
                estimates. Connecting and approving a plan do not publish workouts.
              </li>
              <li>
                Intervals.icu may forward workouts within approximately the next 7 days. Sync with
                Garmin Connect and check the date, steps and targets on your watch. Calendar access,
                Garmin forwarding and watch receipt are separate; forwarding and watch delivery are
                not verified here.
              </li>
            </ol>
            <p>
              Garmin Activity/Health imports are separate, manually initiated and require no
              Intervals.icu account.
            </p>
            <p>
              Disconnect removes only the local key. Published workouts and forwarding remain in
              Intervals.icu. Regenerate or clear the key there to revoke it.
            </p>
          </details>
        </CredentialDialog>
      )}
      {removeOpen && (
        <ConfirmDialog
          open
          title="Disconnect Intervals.icu?"
          confirmText="Disconnect"
          variant="destructive"
          description={`Remove your saved key from Running Coach. Previously published workouts and Garmin forwarding settings remain in Intervals.icu. Clear or regenerate the key there to revoke it at the provider. ${error}`}
          pending={Boolean(pending)}
          onConfirm={() => void disconnect()}
          onClose={() => setRemoveOpen(false)}
        />
      )}
    </>
  )
}
