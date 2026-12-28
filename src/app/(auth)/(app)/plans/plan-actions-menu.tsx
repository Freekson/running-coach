import { useEffect, useId, useRef, useState } from 'react'
import { Ellipsis } from 'lucide-react'
import { Button, ButtonLink } from '@/components/ui/Button'
import styles from './plans.module.scss'

export function PlanActionsMenu({
  name,
  updateHref,
  onRename,
  onPause,
  onFinish,
  disabled,
}: {
  name: string
  updateHref?: string
  onRename?: () => void
  onPause?: () => void
  onFinish?: () => void
  disabled: boolean
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function close() {
    setOpen(false)
    root.current?.querySelector('button')?.focus()
  }

  if (!updateHref && !onRename && !onPause && !onFinish) return null
  return (
    <div
      ref={root}
      className={styles.actionDisclosure}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation()
          close()
        }
      }}
    >
      <Button
        variant="secondary"
        className={styles.iconAction}
        aria-label={`Plan actions for ${name}`}
        title="Plan actions"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
      </Button>
      {open && (
        <div id={id} className={styles.actionList}>
          {updateHref && (
            <ButtonLink href={updateHref} variant="secondary" disabled={disabled} onClick={close}>
              Update plan
            </ButtonLink>
          )}
          {onRename && (
            <Button
              variant="secondary"
              disabled={disabled}
              onClick={() => {
                close()
                onRename()
              }}
            >
              Rename plan
            </Button>
          )}
          {onPause && (
            <Button
              variant="secondary"
              disabled={disabled}
              onClick={() => {
                close()
                onPause()
              }}
            >
              Pause plan
            </Button>
          )}
          {onFinish && (
            <Button
              variant="secondary"
              className={styles.finishAction}
              disabled={disabled}
              onClick={() => {
                close()
                onFinish()
              }}
            >
              Finish plan
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
