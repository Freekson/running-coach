'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarArrowUp, ExternalLink } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog'
import { FormField } from '@/components/ui/FormField'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { useToast } from '@/components/ui/Toast'
import type { ProviderConnectionStatus } from '@/lib/provider-connection-status'
import {
  intervalsPaceMessages,
  intervalsPaceStatusSchema,
  type IntervalsPaceStatus,
} from '@/lib/intervals-pace-status'
import styles from './intervals-connection.module.scss'

const endpoint = '/api/integrations/intervals'
const disconnected: ProviderConnectionStatus = {
  provider: 'INTERVALS',
  status: 'DISCONNECTED',
  createdAt: null,
  updatedAt: null,
}

async function errorMessage(response: Response) {
  if (response.status === 401) return 'Your session expired. Sign in again.'
  if (response.status === 403) return 'The request was blocked. Refresh the page and try again.'
  if (response.status === 400) return 'Enter a valid API key without spaces (8–2048 characters).'
  if (response.status === 413) return 'The API key is too long.'
  if (response.status === 422)
    return 'Intervals.icu rejected this key. It may be invalid or revoked. Replace it with a key from your own account.'
  if (response.status === 429) return 'Intervals.icu is rate limiting requests. Try again later.'
  try {
    const body: unknown = await response.json()
    if (
      body &&
      typeof body === 'object' &&
      'code' in body &&
      body.code === 'KEY_STORAGE_UNCONFIGURED'
    )
      return 'Key storage is not configured. Contact the site administrator.'
    if (
      response.status === 409 &&
      body &&
      typeof body === 'object' &&
      'code' in body &&
      body.code === 'CONNECTION_CHANGED'
    )
      return 'Your connection changed while this key was being checked. Refresh the page and try again.'
  } catch {
    // A provider outage may not return JSON.
  }
  if (response.status === 409)
    return 'Your saved Intervals.icu key is missing or unavailable. Connect or replace the key.'
  return 'The connection is temporarily unavailable. Try again later.'
}

export function IntervalsConnection({
  initial,
  deliveryInitial,
}: {
  initial?: ProviderConnectionStatus
  deliveryInitial?: IntervalsPaceStatus
}) {
  const connection = initial?.provider === 'INTERVALS' ? initial : disconnected
  return (
    <IntervalsConnectionPanel
      key={`${connection.status}:${connection.updatedAt}`}
      initial={connection}
      deliveryInitial={deliveryInitial}
    />
  )
}

function IntervalsConnectionPanel({
  initial,
  deliveryInitial,
}: {
  initial: ProviderConnectionStatus
  deliveryInitial?: IntervalsPaceStatus
}) {
  const router = useRouter()
  const toast = useToast()
  const [connection, setConnection] = useState(initial)
  const [apiKey, setApiKey] = useState('')
  const [keyOpen, setKeyOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [pending, setPending] = useState<'connect' | 'test' | 'disconnect' | 'pace' | null>(null)
  const incomingDeliveryVersion = JSON.stringify([
    deliveryInitial?.status,
    deliveryInitial?.source,
    deliveryInitial?.verifiedAt,
  ])
  const [deliveryVersion, setDeliveryVersion] = useState(incomingDeliveryVersion)
  const [delivery, setDelivery] = useState<IntervalsPaceStatus | null>(deliveryInitial ?? null)
  const [deliveryError, setDeliveryError] = useState('')
  const [error, setError] = useState('')
  // Refresh merges new server props into this mounted panel. Equivalent snapshots
  // must retain local preparation results; changed snapshots supersede them.
  if (deliveryVersion !== incomingDeliveryVersion) {
    setDeliveryVersion(incomingDeliveryVersion)
    setDelivery(deliveryInitial ?? null)
    setDeliveryError('')
  }
  const displayedError = error || deliveryError
  const saved = connection.status !== 'DISCONNECTED'
  const connected = connection.status === 'CONNECTED'
  const prerequisite = !saved
    ? 'Connect your account to test calendar access and prepare workout delivery.'
    : connection.status === 'ERROR'
      ? 'Replace your key to prepare workout delivery, or test it again to check access.'
      : null
  const label = connected
    ? 'Connected'
    : connection.status === 'KEY_SAVED'
      ? 'Key saved'
      : saved
        ? 'Connection issue'
        : 'Not configured'

  function closeKey() {
    if (pending) return
    setKeyOpen(false)
    setApiKey('')
    setError('')
  }

  async function run(action: 'connect' | 'test' | 'disconnect') {
    if (pending) return
    setPending(action)
    setError('')
    setDeliveryError('')
    try {
      const response = await fetch(endpoint, {
        method: action === 'connect' ? 'PUT' : action === 'test' ? 'POST' : 'DELETE',
        credentials: 'same-origin',
        cache: 'no-store',
        ...(action === 'connect'
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ apiKey }),
            }
          : {}),
      })
      if (!response.ok) {
        setError(await errorMessage(response))
        if (action === 'test' && response.status === 422) {
          setConnection({ ...connection, status: 'ERROR' })
          router.refresh()
        }
        return
      }
      if (action === 'disconnect') {
        setDelivery(null)
        setConnection(disconnected)
        setRemoveOpen(false)
      } else {
        const status: ProviderConnectionStatus = await response.json()
        if (status.provider !== 'INTERVALS') throw new Error('Unexpected provider')
        setConnection(status)
        if (action === 'connect') setDelivery(null)
        setKeyOpen(false)
        setApiKey('')
        if (action === 'test' && status.status !== 'CONNECTED') {
          setError(
            'Your connection changed during the test. Test the current key again or reconnect.',
          )
          router.refresh()
          return
        }
      }
      toast(
        'success',
        action === 'connect'
          ? 'Intervals.icu key saved. Test the connection to confirm access.'
          : action === 'test'
            ? 'Intervals.icu calendar access verified. Garmin watch delivery is not verified.'
            : 'Intervals.icu disconnected from Running Coach.',
        'intervals-connection',
      )
      router.refresh()
    } catch {
      setError('Unable to reach the server. Check your connection and try again.')
    } finally {
      setPending(null)
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (apiKey.length < 8 || apiKey.length > 2048 || !/^[\x21-\x7e]+$/.test(apiKey)) {
      setError('Enter a valid API key without spaces (8–2048 characters).')
      return
    }
    void run('connect')
  }

  async function prepareDelivery() {
    if (pending) return
    setPending('pace')
    setError('')
    setDeliveryError('')
    try {
      const response = await fetch(`${endpoint}/pace`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!response.ok) {
        let message =
          response.status === 401
            ? 'Your session expired. Sign in again.'
            : response.status === 409
              ? 'Your connection changed. Reconnect or prepare delivery again.'
              : 'Unable to prepare workout delivery. Try again later.'
        try {
          const body: unknown = await response.json()
          if (body && typeof body === 'object' && 'code' in body) {
            const known = Object.entries(intervalsPaceMessages).find(([code]) => code === body.code)
            if (known) message = known[1]
          }
        } catch {
          /* Only known safe recovery copy is displayed. */
        }
        setDeliveryError(message)
        setDelivery({ status: 'FAILED', source: null, verifiedAt: null })
        return
      }
      const parsed = intervalsPaceStatusSchema.safeParse(await response.json())
      if (!parsed.success || parsed.data.status !== 'READY')
        throw new Error('Invalid delivery response')
      setDelivery(parsed.data)
      toast(
        'success',
        'Workout delivery settings verified. Garmin watch delivery is not verified.',
        'intervals-delivery',
      )
    } catch {
      setDeliveryError('Unable to reach delivery preparation. Check your connection and try again.')
      setDelivery({ status: 'FAILED', source: null, verifiedAt: null })
    } finally {
      setPending(null)
    }
  }

  return (
    <Card as="section" className={styles.card} aria-label="Intervals.icu workout delivery">
      <div className={styles.header}>
        <SectionHeading
          icon={CalendarArrowUp}
          title="Intervals.icu"
          subtitle="Send approved workouts to your Intervals.icu calendar."
          level={2}
        />
        <Badge
          tone={
            connected
              ? 'success'
              : saved && connection.status !== 'KEY_SAVED'
                ? 'warning'
                : 'neutral'
          }
        >
          {label}
        </Badge>
      </div>
      <p>
        {connected
          ? 'Calendar access verified. Garmin forwarding and watch delivery are not verified.'
          : connection.status === 'KEY_SAVED'
            ? 'Test the saved key to confirm calendar access.'
            : saved
              ? 'The saved key was rejected or is unavailable.'
              : 'Use a personal API key from your own account.'}
      </p>
      <div className={styles.actions}>
        <Button
          variant={saved ? 'secondary' : 'primary'}
          disabled={Boolean(pending)}
          onClick={() => {
            setError('')
            setDeliveryError('')
            setKeyOpen(true)
          }}
        >
          {saved ? 'Replace Intervals.icu key' : 'Connect Intervals.icu'}
        </Button>
        <Button
          variant="secondary"
          disabled={Boolean(pending) || !saved}
          aria-describedby={prerequisite ? 'intervals-prerequisite' : undefined}
          loading={pending === 'test'}
          onClick={() => void run('test')}
        >
          Test connection
        </Button>
        {saved && (
          <Button
            variant="secondary"
            disabled={Boolean(pending)}
            onClick={() => {
              setError('')
              setRemoveOpen(true)
            }}
          >
            Disconnect Intervals.icu
          </Button>
        )}
      </div>
      {prerequisite && <p id="intervals-prerequisite">{prerequisite}</p>}
      <div className={styles.preparation}>
        {saved && (
          <p id="intervals-preparation-warning">
            Preparing or publishing pace workouts may configure missing Run threshold and zone
            settings. This can affect zones and load estimates in Intervals.icu. Existing settings
            are preserved; delivery references are not fitness measurements.
          </p>
        )}
        <Button
          variant="secondary"
          disabled={Boolean(pending) || !saved || connection.status === 'ERROR'}
          aria-describedby={
            [prerequisite && 'intervals-prerequisite', saved && 'intervals-preparation-warning']
              .filter(Boolean)
              .join(' ') || undefined
          }
          loading={pending === 'pace'}
          onClick={() => void prepareDelivery()}
        >
          Prepare workout delivery
        </Button>
      </div>
      {delivery?.status === 'CHECKING' && (
        <p id="intervals-preparation-status" role="status">
          Delivery preparation started. Refresh to check its status, or retry if it was interrupted.
        </p>
      )}
      {saved && connection.status !== 'ERROR' && delivery?.status === 'READY' && (
        <p role="status">
          Delivery settings verified. Preparation does not publish workouts. Garmin Connect and
          watch receipt remain unverified.
        </p>
      )}
      {delivery?.status === 'FAILED' && !displayedError && (
        <p role="status">
          Delivery preparation needs attention. Prepare workout delivery again before publishing.
        </p>
      )}
      {displayedError && !keyOpen && !removeOpen && (
        <p role="alert" className={styles.error}>
          {displayedError}
        </p>
      )}
      <details className={styles.guide}>
        <summary>Setup steps & Garmin forwarding</summary>
        <ol>
          <li>
            In your Intervals.icu Developer Settings, copy your personal API key. Connect it here,
            then use Test connection to check calendar access.
          </li>
          <li>
            Use Prepare workout delivery to verify pace settings before publishing. Missing values
            can be configured automatically; no threshold-pace entry is needed.
          </li>
          <li>
            For watch delivery, open Intervals.icu Settings → Connections → Garmin Connect. Connect
            your Garmin account, enable <strong>Upload planned workouts</strong> and approve the
            upload permission.
          </li>
          <li>
            Explicitly Publish from an approved plan. Intervals.icu may forward workouts within
            approximately the next 7 days. Sync with Garmin Connect and check the workout on your
            watch; publication alone does not verify watch receipt.
          </li>
        </ol>
        <p>Connecting, testing, preparing delivery and approving a plan do not publish workouts.</p>
        <p>
          Garmin Activity/Health Sync now imports completed data independently, is manually
          initiated and requires no Intervals.icu account.
        </p>
        <a href="https://intervals.icu/settings" target="_blank" rel="noopener noreferrer">
          Open Intervals.icu settings{' '}
          <ExternalLink size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
        </a>
      </details>
      {keyOpen && (
        <Dialog
          open
          title={saved ? 'Replace Intervals.icu key' : 'Connect Intervals.icu'}
          description="Use a personal API key from your own Intervals.icu account."
          onClose={closeKey}
          pending={Boolean(pending)}
          actions={
            <>
              <Button variant="secondary" onClick={closeKey} disabled={Boolean(pending)}>
                Cancel
              </Button>
              <Button
                type="submit"
                form="intervals-key-form"
                loading={pending === 'connect'}
                disabled={!apiKey}
              >
                Connect
              </Button>
            </>
          }
        >
          <form id="intervals-key-form" onSubmit={save} className={styles.form} noValidate>
            <p>
              Personal keys grant broad access. Running Coach uses the planned-workout calendar and
              Run delivery settings. Preparing or publishing pace workouts may configure missing
              threshold and zone settings, affecting Intervals.icu zones and load estimates.
              Connecting alone does not change those settings.
            </p>
            <FormField
              id="intervals-api-key"
              label="Intervals.icu API key"
              type="password"
              autoComplete="off"
              autoFocus
              spellCheck={false}
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value)
                setError('')
              }}
              minLength={8}
              maxLength={2048}
              required
              disabled={Boolean(pending)}
              error={error}
            />
            <p>
              Stored encrypted. Saved keys cannot be viewed again. Replacing a key resets its tested
              status. Disconnect removes the key from Running Coach; to revoke it at Intervals.icu,
              clear or regenerate it in Developer Settings.
            </p>
          </form>
        </Dialog>
      )}
      {removeOpen && (
        <ConfirmDialog
          open
          title="Disconnect Intervals.icu?"
          description={
            error ||
            'Remove your saved key from Running Coach. Previously published workouts and Garmin forwarding settings remain in Intervals.icu. Clear or regenerate the key there to revoke it at the provider.'
          }
          confirmText="Disconnect"
          variant="destructive"
          pending={Boolean(pending)}
          onConfirm={() => run('disconnect')}
          onClose={() => setRemoveOpen(false)}
        />
      )}
    </Card>
  )
}
