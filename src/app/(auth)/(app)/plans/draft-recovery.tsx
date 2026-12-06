'use client'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/Button'
export function DraftRecovery({ id, json }: { id: string; json: string }) {
  return (
    <Button
      variant="secondary"
      onClick={() => {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
        const link = document.createElement('a')
        link.href = url
        link.download = `plan-draft-${id}.json`
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }}
    >
      <Download size={18} strokeWidth={2} aria-hidden="true" />
      Download draft
    </Button>
  )
}
