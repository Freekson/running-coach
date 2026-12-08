'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import styles from './Skeleton.module.scss'

export function Skeleton({
  shape = 'line',
}: {
  shape?: 'line' | 'short' | 'title' | 'value' | 'control' | 'action' | 'chart' | 'circle'
}) {
  return <span className={`${styles.block} ${styles[shape]}`} aria-hidden="true" />
}

export function InlineSkeleton() {
  return <span className={`${styles.block} ${styles.inline}`} aria-hidden="true" />
}

/** Keep announcements outside busy decorative content. */
export function SkeletonRegion({
  label,
  children,
  className,
  as: Tag = 'div',
  showRecovery = true,
}: {
  label: string
  children: ReactNode
  className?: string
  as?: 'div' | 'main'
  showRecovery?: boolean
}) {
  return (
    <Tag className={[styles.region, className].filter(Boolean).join(' ')}>
      <span className={styles.srOnly} role="status">
        {label}
      </span>
      <div className={styles.content} role="region" aria-busy="true" aria-label={label}>
        <div className={styles.content} aria-hidden="true">
          {children}
        </div>
      </div>
      {showRecovery && <LoadingRecovery />}
    </Tag>
  )
}

export function LoadingRecovery() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 30_000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className={slow ? styles.recovery : styles.srOnly}>
      <p role="status">
        {slow ? 'This is taking longer than expected. You can reload to try again.' : ''}
      </p>
      {slow && (
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Reload page
        </Button>
      )}
    </div>
  )
}

export function SkeletonFields({ count = 4 }: { count?: number }) {
  return (
    <div className={styles.fields}>
      {Array.from({ length: count }, (_, index) => (
        <div className={styles.stack} key={index}>
          <Skeleton shape="short" />
          <Skeleton shape="control" />
        </div>
      ))}
    </div>
  )
}

export function ChartSkeleton({ label = 'Loading chart' }: { label?: string }) {
  return (
    <SkeletonRegion label={label}>
      <Skeleton shape="chart" />
    </SkeletonRegion>
  )
}
