import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button, ButtonLink, type ButtonProps, type ButtonLinkProps } from '@/components/ui/Button'
import styles from './BackLink.module.scss'
export type BackLinkProps = Omit<ButtonLinkProps, 'variant' | 'children'> & { children: ReactNode }
export type BackButtonProps = Omit<ButtonProps, 'variant' | 'children'> & { children: ReactNode }
export function BackLink({ children, className, ...props }: BackLinkProps) {
  return (
    <ButtonLink
      {...props}
      variant="secondary"
      className={[styles.back, className].filter(Boolean).join(' ')}
    >
      <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
      <span>{children}</span>
    </ButtonLink>
  )
}
export function BackButton({ children, className, ...props }: BackButtonProps) {
  return (
    <Button
      {...props}
      variant="secondary"
      className={[styles.back, className].filter(Boolean).join(' ')}
    >
      <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
      <span>{children}</span>
    </Button>
  )
}
