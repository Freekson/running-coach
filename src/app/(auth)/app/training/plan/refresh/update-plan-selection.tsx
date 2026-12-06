'use client'

import { useState } from 'react'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Select } from '@/components/ui/Select'
import { EmptyState } from '@/components/ui/States'
import type { ApprovedPlanChoice } from '@/lib/plan-refresh'
import styles from '../plan-detail.module.scss'

export function UpdatePlanSelection({
  plans,
  unavailable = false,
}: {
  plans?: ApprovedPlanChoice[]
  unavailable?: boolean
}) {
  const [selectedId, setSelectedId] = useState('')
  const selected = plans?.find((plan) => plan.id === selectedId)
  return (
    <main className={styles.screen}>
      <div className={styles.actions}>
        <ButtonLink href="/app/plans" variant="secondary">
          Back to Plans
        </ButtonLink>
      </div>
      <header>
        <h1>Update training plan</h1>
        <p>
          Update the next weeks from saved training context while preserving completed workouts and
          old versions.
        </p>
        <p>Garmin Sync now is a separate manual action.</p>
      </header>
      <Card className={styles.card}>
        {!plans ? (
          <EmptyState
            title="Plans unavailable"
            description="Saved plans could not be loaded. Your drafts and versions are preserved."
            action={
              <ButtonLink href="/app/training/plan/refresh" variant="secondary">
                Try again
              </ButtonLink>
            }
          />
        ) : !plans.length ? (
          <EmptyState
            title="No approved plans yet"
            description="Save a training plan before updating its next weeks."
            action={<ButtonLink href="/app/training/plan/new">Create plan</ButtonLink>}
          />
        ) : (
          <>
            {unavailable && (
              <p role="alert">The selected plan is unavailable. Choose one of your saved plans.</p>
            )}
            <div className={styles.selector}>
              <Select
                id="plan-to-update"
                label="Training plan"
                value={selectedId}
                options={[
                  { value: '', label: 'Choose a plan' },
                  ...plans.map((plan) => ({
                    value: plan.id,
                    label: plan.goalName,
                    description: `Version ${plan.revisionNumber}`,
                  })),
                ]}
                onChange={setSelectedId}
              />
            </div>
            {selected && <p>Version {selected.revisionNumber}</p>}
            <div className={styles.actions}>
              <ButtonLink
                href={selected ? `/app/training/plan/refresh?planId=${selected.id}` : '/app/plans'}
                disabled={!selected}
              >
                Update plan
              </ButtonLink>
              {selected && (
                <ButtonLink href={`/app/training/plan/${selected.id}`} variant="secondary">
                  View plan history
                </ButtonLink>
              )}
            </div>
          </>
        )}
      </Card>
    </main>
  )
}
