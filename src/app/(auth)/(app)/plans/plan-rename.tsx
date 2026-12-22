'use client'

import { useId, useState } from 'react'
import { PencilLine } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { FormField } from '@/components/ui/FormField'
import { useToast } from '@/components/ui/Toast'
import type { LifecycleActions } from '@/lib/plan-lifecycle'
import styles from './plans.module.scss'

export function PlanRename({
  planId,
  name,
  fallbackName,
  onRename,
  onChanged,
  iconOnly = false,
  disabled = false,
}: {
  planId: string
  name: string | null
  fallbackName: string
  onRename: NonNullable<LifecycleActions['onRename']>
  onChanged?: () => void
  iconOnly?: boolean
  disabled?: boolean
}) {
  const id = useId()
  const toast = useToast()
  const [open, setOpen] = useState(false)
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
      setOpen(false)
      onChanged?.()
      toast('success', 'Plan name saved.')
    } catch {
      setError('The plan could not be renamed. Please try again.')
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <Button
        variant="secondary"
        size={iconOnly ? 'compact' : 'default'}
        className={iconOnly ? styles.renameButton : undefined}
        aria-label={iconOnly ? `Rename plan ${name ?? fallbackName}` : undefined}
        title={iconOnly ? 'Rename plan' : undefined}
        disabled={disabled}
        onClick={() => {
          setValue(name ?? '')
          setError('')
          setOpen(true)
        }}
      >
        <PencilLine size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
        {!iconOnly && 'Rename plan'}
      </Button>
      {open && (
        <Dialog
          open
          title="Rename plan"
          description="Choose a name for this plan. Leave it blank to use the default."
          onClose={() => setOpen(false)}
          pending={pending}
          actions={
            <>
              <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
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
      )}
    </>
  )
}
