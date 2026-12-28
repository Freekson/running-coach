'use client'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { Select } from '@/components/ui/Select'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { EmptyState, LoadingState } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import type { PlansOverview } from '@/lib/plans-overview'
import type { LifecycleActions } from '@/lib/plan-lifecycle'
import type { GarminSyncState } from '@/lib/garmin-sync-state'
import type { PublicationActions } from '../training/plan/revision-publication'
import { BrowserDraftsPanel } from './browser-drafts-panel'
import { PlanCard } from './plan-card'
import { PlanLifecycleDialog } from './plan-lifecycle-dialog'
import { AssessmentPlanCard } from './assessment-plan-card'
import { browserDrafts, removeBrowserDrafts, type BrowserDraft } from './browser-drafts'
import { wizardGoalStorageKey, wizardStorageKey } from '../training/plan/new/wizard-state'
import styles from './plans.module.scss'
type Plan = PlansOverview['plans'][number]
type Choice =
  | { kind: 'cancel' | 'pause' | 'cleanup'; plan: Plan }
  | { kind: 'delete-assessment'; assessment: PlansOverview['assessments'][number] }
export function PlansScreen({
  data,
  ownerId,
  loading = false,
  actions,
  trainingSync,
  onChanged,
  publicationActions,
  publicationDisconnected,
}: {
  data?: PlansOverview
  ownerId?: string
  loading?: boolean
  actions?: LifecycleActions
  trainingSync?: GarminSyncState
  onChanged?: () => void
  publicationActions?: PublicationActions
  publicationDisconnected?: boolean
}) {
  const locale = useBrowserLocale(),
    notify = useToast()
  const [view, setView] = useState<'active' | 'drafts' | 'past'>('active')
  const [filter, setFilter] = useState<'ALL' | 'COMPLETED' | 'CANCELED'>('ALL')
  const [page, setPage] = useState(1),
    [choice, setChoice] = useState<Choice>()
  const [pending, setPending] = useState(false)
  const [removedDrafts, setRemovedDrafts] = useState<string[]>([])
  const [removedAssessments, setRemovedAssessments] = useState<string[]>([])
  const plans = (data?.plans ?? []).filter((plan) => {
    const retryCancellation = plan.status === 'CANCELED' && plan.cleanup === 'pending'
    const current = plan.status === 'ACTIVE' || plan.status === 'PAUSED'
    return view === 'active'
      ? current || retryCancellation
      : !current && !retryCancellation && (filter === 'ALL' || plan.status === filter)
  })
  const assessments =
    view === 'active'
      ? (data?.assessments ?? []).filter((item) => !removedAssessments.includes(item.assessmentId))
      : []
  const items = [
    ...assessments.map((assessment) => ({ kind: 'assessment' as const, assessment })),
    ...plans.map((plan) => ({ kind: 'plan' as const, plan })),
  ]
  const pages = Math.max(1, Math.ceil(items.length / 9)),
    currentPage = Math.min(page, pages)
  const shown = items.slice((currentPage - 1) * 9, currentPage * 9)
  const singleCurrentPlan = view === 'active' && items.length === 1
  const drafts = data?.drafts.filter((draft) => !removedDrafts.includes(draft.id)) ?? []
  function choose(next: Choice) {
    setChoice(next)
  }
  async function retryWorkoutRemoval(plan: Plan) {
    if (!actions || !plan.revisionId || pending) return
    setPending(true)
    try {
      const result = await actions.onCleanup({
        planId: plan.id,
        expectedRevisionId: plan.revisionId,
        confirm: true,
      })
      if (!result.success) notify('error', result.error)
      else notify('success', 'Future workouts were removed from Intervals.icu.')
      onChanged?.()
    } catch {
      notify('error', 'Workouts could not be removed from Intervals.icu. Please retry.')
    } finally {
      setPending(false)
    }
  }
  async function confirm() {
    if (!choice || !actions || pending) return
    if (choice.kind === 'delete-assessment') {
      setPending(true)
      try {
        let browserCopies: BrowserDraft[] | null = null
        if (ownerId) {
          try {
            browserCopies = browserDrafts(localStorage, ownerId)
          } catch {
            // The server-side deletion can still proceed when storage is unavailable.
          }
        }
        const result = await actions.onDeleteAssessment({
          assessmentId: choice.assessment.assessmentId,
          draftId: choice.assessment.draftId,
          confirm: true,
        })
        if (!result.success) {
          notify('error', result.error)
          onChanged?.()
          return
        }
        if (ownerId) {
          try {
            if (!browserCopies) throw new Error('Browser storage unavailable')
            const draftId = result.draftId
            const selected = !draftId
              ? [
                  wizardStorageKey(ownerId),
                  ...(choice.assessment.goalId
                    ? [wizardGoalStorageKey(ownerId, choice.assessment.goalId)]
                    : []),
                ]
                  .map((key) => browserCopies?.find((entry) => entry.key === key))
                  .find(
                    (entry) =>
                      entry && !entry.draftId && entry.goalId === (choice.assessment.goalId ?? ''),
                  )
              : undefined
            const copies = browserCopies.filter((entry) =>
              draftId
                ? entry.draftId === draftId
                : !!selected && !entry.draftId && entry.raw === selected.raw,
            )
            removeBrowserDrafts(localStorage, ownerId, copies, result.draftId ?? undefined)
          } catch {
            notify('warning', 'The plan was deleted, but browser draft storage is unavailable.')
          }
        }
        setRemovedAssessments((previous) => [...previous, choice.assessment.assessmentId])
        if (result.draftId) setRemovedDrafts((previous) => [...previous, result.draftId!])
        setChoice(undefined)
        onChanged?.()
        notify('success', 'Plan deleted.')
      } catch {
        notify('error', 'The plan could not be deleted. Please retry.')
        onChanged?.()
      } finally {
        setPending(false)
      }
      return
    }
    if (!choice.plan.revisionId || (choice.kind === 'pause' && !actions.onPause)) return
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
          : choice.kind === 'pause' && actions.onPause
            ? await actions.onPause(command)
            : await actions.onEnd({
                ...command,
                status: 'CANCELED',
                removeRemoteWorkouts: true,
              })
      if (!result.success) {
        notify('error', result.error)
        if (choice.kind === 'pause') {
          setChoice(undefined)
          onChanged?.()
        }
        return
      }
      setChoice(undefined)
      onChanged?.()
      notify(
        'success',
        choice.kind === 'cleanup'
          ? 'Future workouts were removed from Intervals.icu.'
          : choice.kind === 'pause'
            ? 'Plan paused.'
            : 'Plan finished.',
      )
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
        {!loading &&
          !data?.assessments.length &&
          !data?.plans.some(
            (plan) =>
              plan.status === 'ACTIVE' ||
              plan.status === 'PAUSED' ||
              (plan.status === 'CANCELED' && plan.cleanup === 'pending'),
          ) && (
            <ButtonLink href="/training/plan/new">
              <Plus size={18} strokeWidth={2} aria-hidden="true" />
              Create plan
            </ButtonLink>
          )}
      </header>
      {loading ? (
        <section className={`${styles.section} ${styles.loadingSection}`}>
          <div className={styles.loadingCenter}>
            <LoadingState label="Loading your plans" />
          </div>
        </section>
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
                    ? items.length <= 1
                      ? 'Current plan'
                      : assessments.length
                        ? 'Plans in progress'
                        : 'Active plans'
                    : 'Past plans'}
                </h2>
                {(view === 'past' || items.length > 1) && (
                  <Badge aria-label={`${items.length} plans`}>{items.length}</Badge>
                )}
              </div>
              {view === 'past' && (
                <div className={styles.filter}>
                  <Select
                    id="past-plan-status"
                    label="Plan status"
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
              <ul
                className={`${styles.list} ${singleCurrentPlan ? styles.currentList : styles.planGrid}`}
              >
                {shown.map((item) => (
                  <li
                    key={
                      item.kind === 'plan'
                        ? `plan:${item.plan.id}`
                        : `assessment:${item.assessment.assessmentId}`
                    }
                  >
                    {item.kind === 'assessment' ? (
                      <AssessmentPlanCard
                        assessment={item.assessment}
                        locale={locale}
                        pending={pending}
                        featured={singleCurrentPlan}
                        onDelete={
                          actions
                            ? () =>
                                choose({ kind: 'delete-assessment', assessment: item.assessment })
                            : undefined
                        }
                      />
                    ) : (
                      <PlanCard
                        plan={item.plan}
                        locale={locale}
                        pending={pending}
                        featured={singleCurrentPlan}
                        trainingSync={trainingSync}
                        publicationActions={publicationActions}
                        publicationDisconnected={publicationDisconnected}
                        onPublicationChanged={onChanged}
                        onCancel={
                          actions ? () => choose({ kind: 'cancel', plan: item.plan }) : undefined
                        }
                        onPause={
                          actions?.onPause
                            ? () => choose({ kind: 'pause', plan: item.plan })
                            : undefined
                        }
                        onCleanup={
                          actions
                            ? () => {
                                if (
                                  (item.plan.status === 'CANCELED' ||
                                    item.plan.status === 'PAUSED') &&
                                  item.plan.cleanup === 'pending'
                                )
                                  void retryWorkoutRemoval(item.plan)
                                else choose({ kind: 'cleanup', plan: item.plan })
                              }
                            : undefined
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
      {choice && (choice.kind === 'pause' || choice.kind === 'cancel') && (
        <PlanLifecycleDialog
          action={choice.kind === 'pause' ? 'pause' : 'finish'}
          name={choice.plan.name ?? choice.plan.goalName}
          pending={pending}
          onClose={() => setChoice(undefined)}
          onConfirm={() => void confirm()}
        />
      )}
      {choice && (choice.kind === 'delete-assessment' || choice.kind === 'cleanup') && (
        <Dialog
          open
          title={
            choice.kind === 'delete-assessment'
              ? `Delete "${choice.assessment.goalName}"?`
              : 'Remove future workouts from Intervals.icu?'
          }
          description={
            choice.kind === 'delete-assessment'
              ? 'The plan draft and assessment will be deleted. Its published workout will also be removed from Intervals.icu. Your goal and recorded activities will remain.'
              : 'Only future, uncompleted and unlocked sessions are eligible for removal.'
          }
          pending={pending}
          onClose={() => setChoice(undefined)}
          actions={
            <>
              <Button variant="secondary" disabled={pending} onClick={() => setChoice(undefined)}>
                Keep plan
              </Button>
              <Button
                variant={choice.kind === 'cleanup' ? 'primary' : 'destructive'}
                loading={pending}
                onClick={() => void confirm()}
              >
                {choice.kind === 'delete-assessment' ? 'Delete plan' : 'Confirm remote cleanup'}
              </Button>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </main>
  )
}
