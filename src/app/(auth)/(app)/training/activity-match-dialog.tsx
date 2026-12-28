'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Link2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import type {
  ActivityMatchingData,
  MatchActivityInput,
  MatchingResult,
} from '@/lib/activity-matching'
import { formatEstimate } from '@/lib/workout-estimate'
import { formatLocalDate } from '@/lib/local-date-format'
import styles from './[id]/activity-detail.module.scss'

export type MatchActivityAction = (input: MatchActivityInput) => Promise<MatchingResult>

export function ActivityMatchDialog({
  data,
  onMatchAction,
}: {
  data: ActivityMatchingData
  onMatchAction: MatchActivityAction
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const candidate = data.candidates.find((item) => item.workoutId === selected)

  async function linkSelected() {
    if (!candidate || pending) return
    setPending(true)
    setError('')
    try {
      const result = await onMatchAction({
        activityId: data.activityId,
        expectedWorkoutId: null,
        planId: candidate.planId,
        expectedRevisionId: candidate.revisionId,
        workoutId: candidate.workoutId,
      })
      if (result.success) {
        setOpen(false)
        router.refresh()
      } else setError(result.error)
    } catch {
      setError('The activity link could not be saved. Reload and try again.')
    } finally {
      setPending(false)
    }
  }

  function openDialog() {
    setSelected('')
    setError('')
    setOpen(true)
  }

  return (
    <>
      <Button variant="secondary" onClick={openDialog}>
        <Link2 size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
        Match planned session
      </Button>
      <Dialog
        open={open}
        title="Choose a planned session"
        icon={<Link2 size={20} strokeWidth={2} aria-hidden="true" focusable="false" />}
        size="wide"
        pending={pending}
        onClose={() => setOpen(false)}
        actions={
          <>
            <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!candidate} loading={pending} onClick={() => void linkSelected()}>
              Link session
            </Button>
          </>
        }
      >
        {data.candidates.length ? (
          <fieldset className={styles.matchChoices} disabled={pending}>
            <legend>Planned sessions</legend>
            {data.candidates.map((item) => (
              <label key={item.workoutId} className={styles.matchChoice}>
                <input
                  type="radio"
                  name="planned-session"
                  value={item.workoutId}
                  checked={selected === item.workoutId}
                  onChange={() => setSelected(item.workoutId)}
                />
                <span>
                  <strong>{item.name}</strong>
                  <span>
                    {formatLocalDate(item.date, 'en-US')} · {item.sport.toLowerCase()}
                  </span>
                  <span>
                    {formatEstimate(item.estimate.distanceMeters, 'distance')} ·{' '}
                    {formatEstimate(item.estimate.durationSeconds, 'time')}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          <p>No compatible unlinked sessions were found.</p>
        )}
        {error && <p role="alert">{error}</p>}
      </Dialog>
    </>
  )
}
