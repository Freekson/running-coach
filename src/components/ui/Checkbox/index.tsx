'use client'

import { useId, type ComponentPropsWithoutRef } from 'react'
import styles from './Checkbox.module.scss'

export type CheckboxProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'children'> & {
  label: string
  hint?: string
}

export function Checkbox({ id, label, hint, className, ...props }: CheckboxProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const description = [props['aria-describedby'], hint && `${inputId}-hint`]
    .filter(Boolean)
    .join(' ')
  return (
    <label htmlFor={inputId} className={[styles.checkbox, className].filter(Boolean).join(' ')}>
      <input {...props} id={inputId} type="checkbox" aria-describedby={description || undefined} />
      <span>
        <span className={styles.label}>{label}</span>
        {hint && (
          <span id={`${inputId}-hint`} className={styles.hint}>
            {hint}
          </span>
        )}
      </span>
    </label>
  )
}
