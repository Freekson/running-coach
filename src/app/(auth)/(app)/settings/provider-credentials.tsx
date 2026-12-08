'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  CircleCheck,
  CircleMinus,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
  Watch,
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
import { garminAccountIssueMessage } from '@/lib/garmin-account-message'
import type { GarminImportStreamState } from '@/server/garmin/data-import'
import { GarminDataImport } from './garmin-data-import'
import styles from './provider-credentials.module.scss'

const endpoint = '/api/integrations/garmin'
const helpUrl = 'https://developer.garmin.com/gc-developer-program/personal/personal-api'

function disconnected(): ProviderConnectionStatus {
  return { provider: 'GARMIN', status: 'DISCONNECTED', createdAt: null, updatedAt: null }
}

function displayStatus(status: ProviderConnectionStatus['status']) {
  switch (status) {
    case 'CONNECTED':
      return { label: 'Connected', tone: 'success' as const, icon: CircleCheck }
    case 'KEY_SAVED':
      return { label: 'Connection issue', tone: 'warning' as const, icon: TriangleAlert }
    case 'VERIFICATION_REQUIRED':
      return { label: 'Connection issue', tone: 'warning' as const, icon: TriangleAlert }
    case 'ERROR':
      return { label: 'Connection issue', tone: 'warning' as const, icon: TriangleAlert }
    case 'EXPIRED':
      return { label: 'Connection issue', tone: 'warning' as const, icon: TriangleAlert }
    default:
      return { label: 'Not connected', tone: 'neutral' as const, icon: CircleMinus }
  }
}

function garminDescription(status: ProviderConnectionStatus['status']) {
  switch (status) {
    case 'CONNECTED':
      return 'Garmin access verified. Activity and health imports are available.'
    case 'KEY_SAVED':
      return 'Garmin access has not been verified. Replace the key to check access.'
    case 'VERIFICATION_REQUIRED':
      return 'This saved key has no verified Garmin account ID. Verify it here or replace the key.'
    case 'ERROR':
      return 'Garmin access could not be verified. Replace the key to resume imports.'
    case 'EXPIRED':
      return 'Garmin access has expired. Replace the key to resume imports.'
    default:
      return 'Connect Garmin to import activities and health data.'
  }
}

async function saveError(response: Response): Promise<string> {
  if (response.status === 409) return garminAccountIssueMessage('ACCOUNT_MISMATCH')!
  if (response.status === 422)
    return 'Garmin access could not be verified. Check your connection and try again.'
  if (response.status === 429) return 'Garmin is rate limiting requests. Try again later.'
  if (response.status === 400) return 'Garmin rejected this API key. Check the key and try again.'
  if (response.status === 401) return 'Your session expired. Sign in again.'
  if (response.status === 403) return 'The request was blocked. Refresh the page and try again.'
  if (response.status === 413) return 'The API key is too long.'
  if (response.status === 415) return 'The request format was rejected. Refresh and try again.'
  if (response.status === 503) {
    try {
      const body: unknown = await response.json()
      if (
        body &&
        typeof body === 'object' &&
        'code' in body &&
        body.code === 'KEY_STORAGE_UNCONFIGURED'
      )
        return 'Key storage is not configured. Contact the site administrator.'
    } catch {
      // An unavailable server may not return JSON.
    }
    return 'Key storage is temporarily unavailable. Try again later.'
  }
  return 'Unable to save the key. Try again.'
}

export function ProviderCredentials({
  initial,
  garminImports = [],
  garminImportPreferenceKey,
}: {
  initial?: ProviderConnectionStatus
  garminImports?: GarminImportStreamState[]
  garminImportPreferenceKey?: string
}) {
  const connection = initial?.provider === 'GARMIN' ? initial : disconnected()
  const version = `${connection.status}:${connection.createdAt}:${connection.updatedAt}`
  return (
    <ProviderCredentialsPanel
      key={`${garminImportPreferenceKey ?? ''}:${version}`}
      initial={connection}
      garminImports={garminImports}
      garminImportPreferenceKey={garminImportPreferenceKey}
    />
  )
}

function ProviderCredentialsPanel({
  initial,
  garminImports,
  garminImportPreferenceKey,
}: {
  initial: ProviderConnectionStatus
  garminImports: GarminImportStreamState[]
  garminImportPreferenceKey?: string
}) {
  const toast = useToast()
  const router = useRouter()
  const [connection, setConnection] = useState(initial)
  const [key, setKey] = useState('')
  const [fieldError, setFieldError] = useState('')
  const [keyOpen, setKeyOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [deleteDataOpen, setDeleteDataOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [checking, setChecking] = useState(false)
  const [connectionIssue, setConnectionIssue] = useState('')
  const saved = connection.status !== 'DISCONNECTED'
  const display = checking
    ? { label: 'Checking', tone: 'neutral' as const, icon: RefreshCw }
    : connectionIssue
      ? displayStatus('ERROR')
      : displayStatus(connection.status)
  const StatusIcon = display.icon

  function closeKey() {
    if (pending) return
    setKey('')
    setFieldError('')
    setKeyOpen(false)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    if (key.length < 8 || key.length > 2048 || !/^[\x21-\x7e]+$/.test(key)) {
      const message = 'Enter a valid API key without spaces (8–2048 characters).'
      setFieldError(message)
      return
    }
    setPending(true)
    setChecking(true)
    setFieldError('')
    setConnectionIssue('')
    let receivedResponse = false
    try {
      const response = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ apiKey: key }),
      })
      receivedResponse = true
      if (!response.ok) {
        const message = await saveError(response)
        setFieldError(message)
        setConnectionIssue(
          `${message}${saved && response.status !== 503 ? ' Your saved key has been kept.' : ''}`,
        )
        return
      }
      const status = providerConnectionStatusSchema.parse(await response.json())
      if (status.provider !== 'GARMIN' || status.status !== 'CONNECTED')
        throw new Error('Unexpected provider response')
      setConnection(status)
      setKey('')
      setKeyOpen(false)
      toast('success', 'Garmin connected.', 'garmin-key')
      router.refresh()
    } catch {
      const message = receivedResponse
        ? 'The server returned an unexpected response. Try again.'
        : 'Network error. The save outcome could not be confirmed. Check your connection and try again.'
      setFieldError(message)
      setConnectionIssue(message)
    } finally {
      setPending(false)
      setChecking(false)
    }
  }

  async function remove() {
    if (pending) return
    setPending(true)
    try {
      const response = await fetch(endpoint, {
        method: 'DELETE',
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!response.ok) {
        toast(
          'error',
          response.status === 401
            ? 'Your session expired. Sign in again.'
            : 'Could not remove the Garmin key. Try again.',
          'garmin-key',
        )
        return
      }
      const removed = disconnected()
      setConnection(removed)
      setConnectionIssue('')
      setRemoveOpen(false)
      toast('success', 'Garmin key removed from Running Coach.', 'garmin-key')
      router.refresh()
    } catch {
      toast('error', 'Network error. Check your connection and try again.', 'garmin-key')
    } finally {
      setPending(false)
    }
  }

  async function verifySavedKey() {
    if (pending) return
    setPending(true)
    setChecking(true)
    try {
      const response = await fetch('/api/integrations/garmin/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          streamId: 'daily_summary',
          action: 'verify',
          browserTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        }),
      })
      if (!response.ok) {
        setConnectionIssue(
          'The saved Garmin key could not be verified. Replace it or try again later.',
        )
        toast(
          'error',
          'The saved Garmin key could not be verified. Replace it or try again later.',
          'garmin-key',
        )
        return
      }
      const statusResponse = await fetch(endpoint, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!statusResponse.ok) throw new Error('Connection status unavailable')
      const status = providerConnectionStatusSchema.parse(await statusResponse.json())
      if (status.provider !== 'GARMIN') throw new Error('Unexpected provider response')
      setConnection(status)
      setConnectionIssue('')
      toast('success', 'Garmin account verified. Choose streams to import.', 'garmin-key')
      router.refresh()
    } catch {
      setConnectionIssue('Network error. Check your connection and try again.')
      toast('error', 'Network error. Check your connection and try again.', 'garmin-key')
    } finally {
      setPending(false)
      setChecking(false)
    }
  }

  async function deleteGarminData() {
    if (pending) return
    setPending(true)
    try {
      const response = await fetch('/api/integrations/garmin/data', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ confirm: 'DELETE_ALL_GARMIN_DATA' }),
      })
      if (!response.ok) {
        toast('error', 'Could not delete imported Garmin data. Try again.', 'garmin-data')
        return
      }
      setConnection(disconnected())
      setConnectionIssue('')
      setDeleteDataOpen(false)
      toast('success', 'Imported Garmin data and account association deleted.', 'garmin-data')
      router.refresh()
    } catch {
      toast('error', 'Network error. Check your connection and try again.', 'garmin-data')
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <Card as="section" className={styles.card} aria-label="Garmin Connect">
        <div className={styles.provider}>
          <div className={styles.providerIdentity}>
            <SectionHeading
              icon={Watch}
              title="Garmin Connect"
              level={2}
              className={styles.providerHeading}
            />
            <div className={styles.statusLine} role="status">
              <Badge tone={display.tone} className={styles.status}>
                <StatusIcon size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                {display.label}
              </Badge>
            </div>
            <p className={styles.description}>
              {checking
                ? 'Checking Garmin access…'
                : connectionIssue
                  ? connectionIssue
                  : garminDescription(connection.status)}
            </p>
          </div>
          <div className={styles.actions}>
            <Button
              variant={saved ? 'secondary' : 'primary'}
              disabled={pending}
              onClick={() => setKeyOpen(true)}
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
                disabled={pending}
                onClick={() => setRemoveOpen(true)}
              >
                <Trash2 size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                Disconnect
              </Button>
            )}
            {connection.status === 'VERIFICATION_REQUIRED' && (
              <Button variant="secondary" onClick={() => void verifySavedKey()} disabled={pending}>
                Verify saved key
              </Button>
            )}
          </div>
        </div>
      </Card>
      {(connection.status === 'CONNECTED' || connection.status === 'KEY_SAVED') &&
        garminImports.length > 0 && (
          <GarminDataImport initial={garminImports} preferenceKey={garminImportPreferenceKey} />
        )}
      <Card as="section" className={styles.card} aria-label="Delete imported Garmin data">
        <div className={styles.dangerZone}>
          <SectionHeading
            icon={Trash2}
            title="Delete imported Garmin data"
            subtitle="Remove Garmin activities, laps, health records and sync history, then reset the Garmin account association."
            level={2}
            className={styles.dangerDetails}
          />
          <Button
            variant="secondary"
            className={styles.dangerButton}
            onClick={() => setDeleteDataOpen(true)}
          >
            <Trash2 size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            Delete all imported Garmin data
          </Button>
        </div>
      </Card>

      {keyOpen && (
        <CredentialDialog
          id="garmin"
          title={saved ? 'Replace Garmin API key' : 'Connect Garmin'}
          description="Enter your Garmin API key to import activities and health data."
          helpUrl={helpUrl}
          helpLabel="Open Garmin Personal API"
          privacyNote="Stored encrypted. Saved keys cannot be viewed again."
          submitLabel={saved ? 'Save key' : 'Connect'}
          value={key}
          error={fieldError}
          pending={pending}
          onChange={(value) => {
            setKey(value)
            setFieldError('')
          }}
          onClose={closeKey}
          onSubmit={save}
        />
      )}
      {removeOpen && (
        <ConfirmDialog
          open
          title="Disconnect Garmin?"
          description="This removes the API key stored in Running Coach. Imports will stop until you connect again. It does not revoke the key at Garmin."
          confirmText="Disconnect"
          variant="destructive"
          onConfirm={remove}
          onClose={() => setRemoveOpen(false)}
          pending={pending}
        />
      )}
      {deleteDataOpen && (
        <ConfirmDialog
          open
          title="Delete all imported Garmin data?"
          description="This permanently deletes imported Garmin activities, laps, health records and sync history. Your Garmin key and account association will also be removed. Other Running Coach data stays intact."
          confirmText="Delete all imported Garmin data"
          variant="destructive"
          onConfirm={deleteGarminData}
          onClose={() => setDeleteDataOpen(false)}
          pending={pending}
        />
      )}
    </>
  )
}
