'use client'

import {
  useLayoutEffect,
  useId,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { X } from 'lucide-react'
import { Button } from '../Button'
import styles from './Dialog.module.scss'

export type DialogProps = {
  open: boolean
  title: string
  description?: string
  icon?: ReactNode
  iconTone?: 'neutral' | 'success' | 'error'
  size?: 'default' | 'wide'
  scroll?: 'dialog' | 'body'
  className?: string
  children: ReactNode
  actions?: ReactNode
  onClose: () => void
  pending?: boolean
}

export function Dialog({
  open,
  title,
  description,
  icon,
  iconTone = 'neutral',
  size = 'default',
  scroll = 'dialog',
  className,
  children,
  actions,
  onClose,
  pending = false,
}: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pointerStartedOnBackdrop = useRef(false)
  const titleId = useId()
  const descriptionId = useId()
  function isBackdropPointer(event: ReactPointerEvent<HTMLDialogElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget) return false
    const bounds = event.currentTarget.getBoundingClientRect()
    return (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
  }
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) element.showModal()
    if (!open && element.open) element.close()
    return () => {
      // Close while still connected so native modal focus returns to its opener
      // before React removes the dialog from the document.
      if (element.open) element.close()
    }
  }, [open])
  return (
    <dialog
      ref={dialog}
      className={[
        styles.dialog,
        size === 'wide' && styles.wide,
        scroll === 'body' && styles.bodyScroll,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      aria-busy={pending || undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button, input, select, textarea, a[href], [tabindex], [contenteditable="true"]',
          ),
        ).filter(
          (element) =>
            element.tabIndex >= 0 &&
            !element.matches(':disabled') &&
            element.getClientRects().length > 0,
        )
        const first = controls[0]
        const last = controls.at(-1)
        if (!first) {
          event.preventDefault()
          return
        }
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onClose()
      }}
      onPointerDown={(event) => {
        pointerStartedOnBackdrop.current = isBackdropPointer(event)
      }}
      onPointerUp={(event) => {
        const shouldClose = pointerStartedOnBackdrop.current && isBackdropPointer(event)
        pointerStartedOnBackdrop.current = false
        if (shouldClose && !pending) onClose()
      }}
      onPointerCancel={() => {
        pointerStartedOnBackdrop.current = false
      }}
    >
      <div className={styles.content}>
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            {icon && (
              <span
                className={[
                  styles.titleIcon,
                  iconTone === 'success' && styles.titleIconSuccess,
                  iconTone === 'error' && styles.titleIconError,
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-hidden="true"
              >
                {icon}
              </span>
            )}
            <h2 id={titleId}>{title}</h2>
          </div>
          <Button
            variant="secondary"
            size="compact"
            className={styles.close}
            aria-label="Close dialog"
            disabled={pending}
            onClick={onClose}
          >
            <X size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
          </Button>
        </header>
        {description && (
          <p id={descriptionId} className={styles.description}>
            {description}
          </p>
        )}
        {children && <div className={styles.body}>{children}</div>}
        {actions && <footer className={styles.actions}>{actions}</footer>}
      </div>
    </dialog>
  )
}

export type ConfirmDialogProps = Omit<DialogProps, 'children' | 'actions'> & {
  confirmText: string
  onConfirm: () => void
  variant?: 'neutral' | 'destructive'
}

export function ConfirmDialog({
  confirmText,
  onConfirm,
  variant = 'neutral',
  ...props
}: ConfirmDialogProps) {
  return (
    <Dialog
      {...props}
      actions={
        <>
          <Button variant="secondary" onClick={props.onClose} disabled={props.pending}>
            Cancel
          </Button>
          <Button
            variant={variant === 'destructive' ? 'destructive' : 'primary'}
            onClick={onConfirm}
            loading={props.pending}
          >
            {confirmText}
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  )
}
