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
      tooltip.style.width = `${Math.min(360, window.innerWidth - 32)}px`
      tooltip.style.left = `${Math.max(16, Math.min(anchor.left, window.innerWidth - tooltip.getBoundingClientRect().width - 16))}px`
      const below = window.innerHeight - anchor.bottom - 16
      const above = anchor.top - 16
      const useBelow = below >= tooltip.getBoundingClientRect().height || below >= above
      tooltip.style.maxHeight = `${Math.max(1, useBelow ? below : above)}px`
      tooltip.style.top = `${useBelow ? anchor.bottom + 8 : Math.max(16, anchor.top - tooltip.getBoundingClientRect().height - 8)}px`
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
