import { Repeat2 } from 'lucide-react'
import { formatDuration } from '@/lib/workout-estimate'
import type { WorkoutNode } from '@/schemas/workout-definition.v1'
import styles from './WorkoutSteps.module.scss'

export function WorkoutSteps({
  nodes,
  nested = false,
}: {
  nodes: WorkoutNode[]
  nested?: boolean
}) {
  return (
    <ol className={styles.steps} data-nested={nested || undefined}>
      {nodes.map((node, index) => (
        <li key={index} data-repeat={node.type === 'repeat' || undefined}>
          <div className={styles.body}>
            {node.type === 'repeat' ? (
              <>
                <div className={styles.heading}>
                  <strong>Repeat {node.count} times</strong>
                  <span className={styles.repeatCount}>
                    <Repeat2 size={16} strokeWidth={2} aria-hidden="true" />
                    {node.count}
                  </span>
                </div>
                <WorkoutSteps nodes={node.steps} nested />
              </>
            ) : (
              <>
                {node.name && <strong className={styles.name}>{node.name}</strong>}
                <p className={styles.description}>
                  {node.termination.type === 'time'
                    ? formatDuration(node.termination.durationSeconds)
                    : node.termination.type === 'distance'
                      ? `${node.termination.distanceMeters} m`
                      : 'Until lap press'}
                  {' · '}
                  {node.target.type === 'free'
                    ? 'Free effort'
                    : node.target.type === 'heartRate'
                      ? `${node.target.minBpm}–${node.target.maxBpm} bpm`
                      : `${formatDuration(node.target.minSecondsPerKm)}–${formatDuration(node.target.maxSecondsPerKm)} /km`}
                </p>
              </>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}
