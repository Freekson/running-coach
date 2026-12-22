'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { toastRedirectPath } from '@/components/ui/Toast/toast-redirect'
import { browserDrafts, removeBrowserDrafts } from '../../../plans/browser-drafts'
import { wizardStateSchema } from './wizard-state'
import { recoverWizardApprovalAction } from './actions'

export function DraftApprovalRecovery({
  ownerId,
  draftId,
  goalId,
  planId,
}: {
  ownerId: string
  draftId: string
  goalId?: string
  planId?: string
}) {
  const router = useRouter()
  const notify = useToast()
  const [pending, setPending] = useState(false)
  const busy = useRef(false)
  async function recover() {
    if (busy.current) return
    busy.current = true
    setPending(true)
    let navigating = false
    try {
      const drafts = browserDrafts(window.localStorage, ownerId).filter(
        (draft) => draft.draftId === draftId && (!goalId || draft.goalId === goalId),
      )
      for (const draft of drafts) {
        const parsed = wizardStateSchema.safeParse(JSON.parse(draft.raw))
        if (!parsed.success || !parsed.data.exportState?.result || !parsed.data.setup) continue
        const result = await recoverWizardApprovalAction(
          {
            goalId: parsed.data.goalId || null,
            draftId: parsed.data.setup.draftId,
            requestId: parsed.data.exportState.result.requestId,
          },
          parsed.data.text,
        )
        if (!result.success) {
          notify('error', result.error, 'plan-creation-error')
          return
        }
        if (!result.value || (planId && result.value.planId !== planId)) continue
        try {
          removeBrowserDrafts(
            window.localStorage,
            ownerId,
            drafts.filter((copy) => copy.raw === draft.raw),
          )
        } catch {
          /* Already saved. */
        }
        router.replace(
          toastRedirectPath(
            `/training/plan/${encodeURIComponent(result.value.planId)}`,
            planId ? 'training-plan-updated' : 'training-plan-saved',
          ),
        )
        navigating = true
        return
      }
      notify(
        'error',
        'A matching saved plan could not be confirmed. Return to Plans to review your plans and drafts.',
        'plan-creation-error',
      )
    } catch {
      notify(
        'error',
        'The saved plan could not be checked. Try again or return to Plans.',
        'plan-creation-error',
      )
    } finally {
      if (!navigating) {
        busy.current = false
        setPending(false)
      }
    }
  }
  return (
    <Button onClick={() => void recover()} loading={pending}>
      Check whether plan was saved
    </Button>
  )
}
