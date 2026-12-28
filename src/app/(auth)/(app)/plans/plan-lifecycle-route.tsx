'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { endPlanAction, pausePlanAction, renamePlanAction, retryPlanCleanupAction } from './actions'
import { PlanActionsMenu } from './plan-actions-menu'
import { PlanLifecycleDialog } from './plan-lifecycle-dialog'
import { PlanRenameDialog } from './plan-rename'

export function PlanLifecycleRoute({
  name,
  fallbackName,
  planId,
  revisionId,
  updateHref,
  canPause,
  canFinish,
  cleanupPending,
}: {
  name: string | null
  fallbackName: string
  planId: string
  revisionId: string
  updateHref?: string
  canPause: boolean
  canFinish: boolean
  cleanupPending: boolean
}) {
  const router = useRouter()
  const toast = useToast()
  const [choice, setChoice] = useState<'rename' | 'pause' | 'finish'>()
  const [pending, setPending] = useState(false)

  async function submit(action: 'pause' | 'finish' | 'cleanup') {
    if (pending) return
    setPending(true)
    const command = { planId, expectedRevisionId: revisionId, confirm: true as const }
    try {
      const result =
        action === 'pause'
          ? await pausePlanAction(command)
          : action === 'finish'
            ? await endPlanAction({ ...command, status: 'CANCELED', removeRemoteWorkouts: true })
            : await retryPlanCleanupAction(command)
      setChoice(undefined)
      if (!result.success) toast('error', result.error)
      else
        toast(
          'success',
          action === 'pause'
            ? 'Plan paused.'
            : action === 'finish'
              ? 'Plan finished.'
              : 'Future workouts were removed from Intervals.icu.',
        )
    } catch {
      toast('error', 'The action could not be confirmed. Reload the plan before retrying.')
    } finally {
      router.refresh()
      setPending(false)
    }
  }

  return (
    <>
      {cleanupPending && (
        <Button
          variant="secondary"
          loading={pending && !choice}
          onClick={() => void submit('cleanup')}
        >
          Retry workout removal
        </Button>
      )}
      <PlanActionsMenu
        name={name ?? fallbackName}
        updateHref={updateHref}
        onRename={() => setChoice('rename')}
        onPause={canPause ? () => setChoice('pause') : undefined}
        onFinish={canFinish ? () => setChoice('finish') : undefined}
        disabled={pending}
      />
      {choice === 'rename' ? (
        <PlanRenameDialog
          planId={planId}
          name={name}
          fallbackName={fallbackName}
          onRename={renamePlanAction}
          onClose={() => setChoice(undefined)}
          onChanged={() => router.refresh()}
        />
      ) : (
        choice && (
          <PlanLifecycleDialog
            action={choice}
            name={name ?? fallbackName}
            pending={pending}
            onClose={() => setChoice(undefined)}
            onConfirm={() => void submit(choice)}
          />
        )
      )}
    </>
  )
}
