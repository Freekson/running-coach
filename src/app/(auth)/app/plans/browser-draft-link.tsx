'use client'

import { useState } from 'react'
import { ButtonLink } from '@/components/ui/Button'
import { useClientReady } from '@/lib/use-client-ready'
import { readWizard, wizardStorageKey } from '../training/plan/new/wizard-state'

export function BrowserDraftLink({ ownerId }: { ownerId: string }) {
  const ready = useClientReady()
  return ready ? <RestoredBrowserDraftLink key={ownerId} ownerId={ownerId} /> : null
}

function RestoredBrowserDraftLink({ ownerId }: { ownerId: string }) {
  const [available] = useState(() => {
    try {
      return Boolean(readWizard(window.localStorage, wizardStorageKey(ownerId)).goalId)
    } catch {
      // The wizard offers recovery when storage cannot be read.
      return true
    }
  })
  return available ? (
    <ButtonLink href="/app/training/plan/new" variant="secondary">
      Continue browser draft
    </ButtonLink>
  ) : null
}
