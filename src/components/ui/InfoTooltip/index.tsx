'use client'

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import styles from './InfoTooltip.module.scss'

export function InfoTooltip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLSpanElement>(null)
  const pinned = useRef(false)

  useLayoutEffect(() => {
    const tooltip = panel.current
    const button = root.current?.querySelector('button')
    if (!open || !tooltip || !button || !tooltip.showPopover) return
    tooltip.showPopover()
    const position = () => {
      const anchor = button.getBoundingClientRect()
      const dialog = button.closest('dialog')?.getBoundingClientRect()
      const minLeft = Math.max(16, (dialog?.left ?? 0) + 16)
      const maxRight = Math.min(window.innerWidth - 16, (dialog?.right ?? window.innerWidth) - 16)
      const maxWidth = Math.max(1, maxRight - minLeft)
      const width = Math.min(420, maxWidth)
      tooltip.style.width = `${width}px`
      tooltip.style.left = `${Math.max(minLeft, Math.min(anchor.left + anchor.width / 2 - width / 2, maxRight - width))}px`

      const minTop = Math.max(16, (dialog?.top ?? 0) + 16)
      const maxBottom = Math.min(
        window.innerHeight - 16,
        (dialog?.bottom ?? window.innerHeight) - 16,
      )
      const below = Math.max(1, maxBottom - anchor.bottom - 8)
      const above = Math.max(1, anchor.top - minTop - 8)
      const panelHeight = tooltip.getBoundingClientRect().height
      const useBelow = below >= panelHeight || below >= above
      const availableHeight = useBelow ? below : above
      tooltip.style.maxHeight = `${availableHeight}px`
      tooltip.style.top = `${useBelow ? anchor.bottom + 8 : Math.max(minTop, anchor.top - Math.min(panelHeight, availableHeight) - 8)}px`
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      if (tooltip.isConnected) tooltip.hidePopover()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const dismiss = () => {
      pinned.current = false
      setOpen(false)
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) dismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  return (
    <span
      ref={root}
      className={styles.root}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') setOpen(true)
      }}
      onPointerLeave={(event) => {
        if (
          event.pointerType !== 'touch' &&
          !pinned.current &&
          !root.current?.contains(document.activeElement)
        )
          setOpen(false)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          pinned.current = false
          setOpen(false)
        }
      }}
    >
      <Button
        variant="secondary"
        size="compact"
        className={styles.trigger}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onFocus={() => setOpen(true)}
        onClick={() => {
          pinned.current = !pinned.current
          setOpen(pinned.current)
        }}
      >
        <Info size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
      </Button>
      {open && (
        <span ref={panel} id={id} role="tooltip" popover="manual" className={styles.panel}>
          {children}
        </span>
      )}
    </span>
  )
}
