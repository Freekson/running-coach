'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { FormField } from '@/components/ui/FormField'
import { useToast } from '@/components/ui/Toast'
import type { LifecycleActions } from '@/lib/plan-lifecycle'

export function PlanRenameDialog({
  planId,
  name,
  fallbackName,
  onRename,
  onClose,
  onChanged,
}: {
  planId: string
  name: string | null
  fallbackName: string
  onRename: NonNullable<LifecycleActions['onRename']>
  onClose: () => void
  onChanged: () => void
}) {
  const id = useId()
  const toast = useToast()
  const [value, setValue] = useState(name ?? '')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const result = await onRename({ planId, name: value })
      if (!result.success) {
        setError(result.error)
        return
      }
      onClose()
      onChanged()
      toast('success', 'Plan name saved.')
    } catch {
      setError('The plan could not be renamed. Please try again.')
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog
      open
      title="Rename plan"
      description="Choose a name for this plan. Leave it blank to use the default."
      onClose={onClose}
      pending={pending}
      actions={
        <>
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button loading={pending} onClick={() => void save()}>
            Save name
          </Button>
        </>
      }
    >
      <FormField
        id={id}
        label="Plan name"
        optional
        maxLength={160}
        placeholder={fallbackName}
        value={value}
        disabled={pending}
        error={error || undefined}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void save()
          }
        }}
      />
    </Dialog>
  )
}
