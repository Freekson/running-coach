import type { ReactNode } from 'react'
import { SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from './States.module.scss'

export type EmptyStateProps = {
  title: string
  description: string
  action?: ReactNode
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className={styles.state}>
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </div>
  )
}

export type LoadingStateProps = { label: string; size?: 'default' | 'large' }

export function LoadingState({ label, size = 'default' }: LoadingStateProps) {
  if (size === 'large')
    return (
      <SkeletonRegion label={label}>
        <SkeletonFields />
      </SkeletonRegion>
    )
  return (
    <div className={styles.loading} role="status" aria-live="polite">
      <span className="button__spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}
