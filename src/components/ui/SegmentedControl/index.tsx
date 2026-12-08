'use client'

import { useRef } from 'react'
import { Button } from '../Button'
import styles from './SegmentedControl.module.scss'

export type SegmentedControlProps<T extends string> = {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: SegmentedControlProps<T>) {
  const group = useRef<HTMLDivElement>(null)
  return (
    <div ref={group} className={styles.control} role="radiogroup" aria-label={label}>
      {options.map((option, index) => (
        <Button
          key={option.value}
          variant="secondary"
          role="radio"
          aria-checked={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            let next: number
            switch (event.key) {
              case 'ArrowRight':
              case 'ArrowDown':
                next = (index + 1) % options.length
                break
              case 'ArrowLeft':
              case 'ArrowUp':
                next = (index + options.length - 1) % options.length
                break
              case 'Home':
                next = 0
                break
              case 'End':
                next = options.length - 1
                break
              default:
                return
            }
            event.preventDefault()
            group.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus()
            onChange(options[next].value)
          }}
        >
          {option.label}
        </Button>
      ))}
    </div>
  )
}
