'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { useToast } from '@/components/ui/Toast'
import type { ProviderConnectionStatus } from '@/lib/provider-connection-status'
import type { GarminImportStreamState } from '@/lib/garmin-import-state'
import { GarminDataImport } from './garmin-data-import'
import styles from './provider-credentials.module.scss'

export function GarminDataManagement({
  connection,
  garminImports = [],
  garminImportPreferenceKey,
  headingLevel = 2,
  onDisconnected,
}: {
  connection: ProviderConnectionStatus
  garminImports?: GarminImportStreamState[]
  garminImportPreferenceKey?: string
  headingLevel?: 2 | 3
  onDisconnected?: () => void
}) {
  const router = useRouter()
  const toast = useToast()
  const [deleteDataOpen, setDeleteDataOpen] = useState(false)
  const [pending, setPending] = useState(false)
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
      onDisconnected?.()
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
      {(connection.status === 'CONNECTED' || connection.status === 'KEY_SAVED') &&
        garminImports.length > 0 && (
          <GarminDataImport
            initial={garminImports}
            preferenceKey={garminImportPreferenceKey}
            headingLevel={headingLevel}
          />
        )}
      <Card as="section" className={styles.card} aria-label="Delete imported Garmin data">
        <div className={styles.dangerZone}>
          <SectionHeading
            icon={Trash2}
            title="Delete imported Garmin data"
            subtitle="Remove Garmin activities, laps, health records and sync history, then reset the Garmin account association."
            level={headingLevel}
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
