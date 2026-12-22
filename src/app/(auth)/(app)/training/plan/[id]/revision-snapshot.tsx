'use client'

import { Button } from '@/components/ui/Button'
import { Download } from 'lucide-react'

export function RevisionSnapshot({
  json,
  revisionNumber,
  disabled = false,
}: {
  json: string
  revisionNumber: number
  disabled?: boolean
}) {
  return (
    <Button
      variant="secondary"
      disabled={disabled}
      onClick={() => {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
        const link = document.createElement('a')
        link.href = url
        link.download = `training-plan-version-${revisionNumber}.json`
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }}
    >
      <Download size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
      Download plan
    </Button>
  )
}
