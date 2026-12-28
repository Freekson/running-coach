import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'

export function PlanLifecycleDialog({
  action,
  name,
  pending,
  onClose,
  onConfirm,
}: {
  action: 'pause' | 'finish'
  name: string
  pending: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  const pause = action === 'pause'
  return (
    <Dialog
      open
      title={`${pause ? 'Pause' : 'Finish'} "${name}"?`}
      description={
        pause
          ? 'Uncompleted workouts from today onward will be removed from your schedule and Intervals.icu. Resume the plan when you’re ready.'
          : 'Published future workouts will be removed from Intervals.icu. Recorded activities and saved versions will be kept.'
      }
      pending={pending}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            {pause ? 'Keep training' : 'Keep plan'}
          </Button>
          <Button variant={pause ? 'primary' : 'destructive'} loading={pending} onClick={onConfirm}>
            {pause ? 'Pause plan' : 'Finish plan'}
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  )
}
