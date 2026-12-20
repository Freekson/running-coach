'use client'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { Checkbox } from '@/components/ui/Checkbox'
import { Select } from '@/components/ui/Select'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { EmptyState } from '@/components/ui/States'
import { Skeleton, SkeletonRegion } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/Toast'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { PlansOverview } from '@/lib/plans-overview'
import type { LifecycleActions } from '@/lib/plan-lifecycle'
import { BrowserDraftsPanel } from './browser-drafts-panel'
import { PlanCard } from './plan-card'
import { AssessmentPlanCard } from './assessment-plan-card'
import styles from './plans.module.scss'
type Plan = PlansOverview['plans'][number]
type Choice = { kind: 'cancel' | 'cleanup'; plan: Plan }
export function PlansScreen({
  data,
  ownerId,
  loading = false,
  actions,
  onChanged,
}: {
  data?: PlansOverview
  ownerId?: string
  loading?: boolean
  actions?: LifecycleActions
  onChanged?: () => void
}) {
  const locale = useBrowserLocale(),
    notify = useToast()
  const [view, setView] = useState<'active' | 'drafts' | 'past'>('active')
  const [filter, setFilter] = useState<'ALL' | 'COMPLETED' | 'CANCELED'>('ALL')
  const [page, setPage] = useState(1),
    [choice, setChoice] = useState<Choice>()
  const [remote, setRemote] = useState(false),
    [pending, setPending] = useState(false)
  const [removedDrafts, setRemovedDrafts] = useState<string[]>([])
  const plans = (data?.plans ?? []).filter((plan) =>
    view === 'active'
      ? plan.status === 'ACTIVE'
      : plan.status !== 'ACTIVE' && (filter === 'ALL' || plan.status === filter),
  )
  const assessments = view === 'active' ? (data?.assessments ?? []) : []
  const items = [
    ...assessments.map((assessment) => ({ kind: 'assessment' as const, assessment })),
    ...plans.map((plan) => ({ kind: 'plan' as const, plan })),
  ]
  const pages = Math.max(1, Math.ceil(items.length / 9)),
    currentPage = Math.min(page, pages)
  const shown = items.slice((currentPage - 1) * 9, currentPage * 9)
  const drafts = data?.drafts.filter((draft) => !removedDrafts.includes(draft.id)) ?? []
  function choose(next: Choice) {
    setRemote(false)
    setChoice(next)
  }
  async function confirm() {
    if (!choice?.plan.revisionId || !actions || pending) return
    setPending(true)
    try {
      const command = {
        planId: choice.plan.id,
        expectedRevisionId: choice.plan.revisionId,
        confirm: true as const,
      }
      const result =
        choice.kind === 'cleanup'
          ? await actions.onCleanup(command)
          : await actions.onEnd({
              ...command,
              status: 'CANCELED',
              removeRemoteWorkouts: remote,
            })
      if (!result.success) {
        notify('error', result.error)
        return
      }
      setChoice(undefined)
      onChanged?.()
      notify('success', 'Plan updated locally. Check its remote cleanup status in Past plans.')
    } catch {
      notify('error', 'The action could not be confirmed. Reload Plans before retrying.')
    } finally {
      setPending(false)
    }
  }
  return (
    <main className={styles.screen}>
      <header className={styles.header}>
        <div>
          <h1>Plans</h1>
          <p>Build your training plan and manage its next weeks.</p>
        </div>
        {!loading && (
          <ButtonLink href="/training/plan/new">
            <Plus size={18} strokeWidth={2} aria-hidden="true" />
            Create plan
          </ButtonLink>
        )}
      </header>
      {loading ? (
        <SkeletonRegion label="Loading your plans" className={styles.section}>
          <Skeleton shape="control" />
          <div className={`${styles.planGrid} ${styles.list}`}>
            {[1, 2, 3].map((id) => (
              <Card key={id} className={styles.planCard}>
                <Skeleton shape="title" />
                <Skeleton shape="short" />
                <Skeleton shape="value" />
                <Skeleton />
                <Skeleton />
                <Skeleton shape="control" />
              </Card>
            ))}
          </div>
        </SkeletonRegion>
      ) : !data ? (
        <Card className={styles.planCard}>
          <EmptyState
            title="Plans unavailable"
            description="Your plans could not be loaded. Saved drafts and versions are preserved."
            action={
              <ButtonLink href="/plans" variant="secondary">
                Try again
              </ButtonLink>
            }
          />
        </Card>
      ) : (
        <>
          <SegmentedControl
            label="Plan lists"
            value={view}
            options={[
              { value: 'active', label: 'Active' },
              { value: 'drafts', label: 'Drafts' },
              { value: 'past', label: 'Past' },
            ]}
            onChange={(next) => {
              setView(next)
              setPage(1)
            }}
          />
          {view === 'drafts' ? (
            <BrowserDraftsPanel
              ownerId={ownerId}
              drafts={drafts}
              assessments={data.assessments ?? []}
              actions={actions}
              onChanged={onChanged}
              onDeleted={(id) => setRemovedDrafts((previous) => [...previous, id])}
            />
          ) : (
            <section aria-labelledby="plans-list-title" className={styles.section}>
              <div className={styles.sectionHeading}>
                <h2 id="plans-list-title">
                  {view === 'active'
                    ? assessments.length
                      ? 'Plans in progress'
                      : 'Active plans'
                    : 'Past plans'}
                </h2>
                <Badge aria-label={`${items.length} plans`}>{items.length}</Badge>
              </div>
              {view === 'past' && (
                <div className={styles.filter}>
                  <Select
                    id="past-plan-status"
                    label="Outcome"
                    value={filter}
                    options={[
                      { value: 'ALL', label: 'All past plans' },
                      { value: 'COMPLETED', label: 'Completed' },
                      { value: 'CANCELED', label: 'Canceled' },
                    ]}
                    onChange={(next) => {
                      setFilter(next)
                      setPage(1)
                    }}
                  />
                </div>
              )}
              {!items.length && (
                <EmptyState
                  title={view === 'active' ? 'No active plans' : 'No past plans'}
                  description={
                    view === 'active'
                      ? 'Create a plan for a goal, or continue your work in Drafts.'
                      : 'Automatically completed and canceled plans will appear here. Goal achievement is tracked separately.'
                  }
                />
              )}
              <ul className={`${styles.list} ${styles.planGrid}`}>
                {shown.map((item) => (
                  <li
                    key={
                      item.kind === 'plan'
                        ? `plan:${item.plan.id}`
                        : `assessment:${item.assessment.goalId}`
                    }
                  >
                    {item.kind === 'assessment' ? (
                      <AssessmentPlanCard assessment={item.assessment} locale={locale} />
                    ) : (
                      <PlanCard
                        plan={item.plan}
                        locale={locale}
                        pending={pending}
                        onCancel={
                          actions ? () => choose({ kind: 'cancel', plan: item.plan }) : undefined
                        }
                        onCleanup={
                          actions ? () => choose({ kind: 'cleanup', plan: item.plan }) : undefined
                        }
                      />
                    )}
                  </li>
                ))}
              </ul>
              {pages > 1 && (
                <nav aria-label="Plan pages" className={styles.actions}>
                  <Button
                    variant="secondary"
                    disabled={currentPage === 1}
                    onClick={() => setPage(currentPage - 1)}
                  >
                    Previous
                  </Button>
                  <span>
                    Page {currentPage} of {pages}
                  </span>
                  <Button
                    variant="secondary"
                    disabled={currentPage === pages}
                    onClick={() => setPage(currentPage + 1)}
                  >
                    Next
                  </Button>
                </nav>
              )}
            </section>
          )}
        </>
      )}
      {choice && (
        <Dialog
          open
          title={
            choice.kind === 'cleanup'
              ? 'Remove future workouts from Intervals.icu?'
              : `Cancel "${choice.plan.goalName}"?`
          }
          description={
            choice.kind === 'cleanup'
              ? 'Only future, uncompleted and unlocked sessions are eligible for removal.'
              : 'Future sessions will leave your active calendar and reminders. Recorded activities and saved versions stay intact. Goal achievement is evaluated separately from completed activities.'
          }
          pending={pending}
          onClose={() => setChoice(undefined)}
          actions={
            <>
              <Button variant="secondary" disabled={pending} onClick={() => setChoice(undefined)}>
                Keep plan
              </Button>
              <Button
                variant={choice.kind === 'cancel' ? 'destructive' : 'primary'}
                loading={pending}
                onClick={() => void confirm()}
              >
                {choice.kind === 'cleanup' ? 'Confirm remote cleanup' : 'Cancel plan'}
              </Button>
            </>
          }
        >
          {choice.kind !== 'cleanup' && (
            <Checkbox
              label="Also remove published future workouts from Intervals.icu"
              hint="Otherwise published workouts stay there. Removal may need reconnection or a manual retry."
              checked={remote}
              disabled={pending}
              onChange={(event) => setRemote(event.target.checked)}
            />
          )}
        </Dialog>
      )}
    </main>
  )
}
