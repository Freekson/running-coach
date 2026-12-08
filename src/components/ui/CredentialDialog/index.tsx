'use client'

import { useState, type FormEvent } from 'react'
import { Eye, EyeOff, ExternalLink, LockKeyhole } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Input } from '@/components/ui/FormField'
import styles from './CredentialDialog.module.scss'

export type CredentialDialogProps = {
  id: string
  title: string
  description: string
  helpUrl: string
  helpLabel: string
  privacyNote: string
  submitLabel: string
  value: string
  hint?: string
  error?: string
  pending: boolean
  onChange: (value: string) => void
  onClose: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

/** Mount only while open; the owner clears its one-time key on close/success. */
export function CredentialDialog(props: CredentialDialogProps) {
  const [visible, setVisible] = useState(false)
  const formId = `${props.id}-form`
  const inputId = `${props.id}-api-key`
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`
  const describedBy = [props.hint && hintId, props.error && errorId].filter(Boolean).join(' ')
  return (
    <Dialog
      open
      title={props.title}
      description={props.description}
      scroll="body"
      pending={props.pending}
      onClose={props.onClose}
      actions={
        <>
          <Button variant="secondary" onClick={props.onClose} disabled={props.pending}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={props.pending} disabled={!props.value}>
            {props.submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={props.onSubmit}
        className={styles.form}
        noValidate
        ref={(form) => {
          // Native autofocus runs at showModal(), retaining the opener for focus
          // restoration. React autoFocus would steal focus before the dialog opens.
          const input = form?.querySelector('input')
          if (input) input.autofocus = true
        }}
      >
        <label htmlFor={inputId}>API key</label>
        <div className={styles.inputWrap}>
          <Input
            id={inputId}
            type={visible ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your API key"
            value={props.value}
            onChange={(event) => props.onChange(event.target.value)}
            minLength={8}
            maxLength={2048}
            required
            disabled={props.pending}
            aria-invalid={props.error ? true : undefined}
            aria-describedby={describedBy || undefined}
          />
          <Button
            type="button"
            variant="secondary"
            size="compact"
            className={styles.visibility}
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? 'Hide API key' : 'Show API key'}
            aria-pressed={visible}
            disabled={props.pending}
          >
            {visible ? (
              <EyeOff size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            ) : (
              <Eye size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            )}
          </Button>
        </div>
        {props.error && (
          <p id={errorId} className={styles.error} role="alert">
            {props.error}
          </p>
        )}
        <p className={styles.note}>
          <LockKeyhole size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
          {props.privacyNote}
        </p>
        {props.hint && (
          <p id={hintId} className={styles.note}>
            {props.hint}
          </p>
        )}
        <a href={props.helpUrl} target="_blank" rel="noopener noreferrer" className={styles.help}>
          {props.helpLabel}
          <ExternalLink size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
        </a>
      </form>
    </Dialog>
  )
}
