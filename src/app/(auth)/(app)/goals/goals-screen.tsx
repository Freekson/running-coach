'use client'

import { useState } from 'react'
import { Archive, Mountain, Pencil, Plus, RotateCcw, Target, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { Select } from '@/components/ui/Select'
import { ButtonLink } from '@/components/ui/Button'
import { GoalForm, goalTypes } from './goal-form'
import { evaluateGoalFeasibility, type FeasibilityContext } from '@/lib/goal-feasibility'
import type { GoalFields, GoalType, GoalView } from './goal-view'
import { goalStatus, GoalProgressContent, statusLabels } from './goal-progress'
import { goalInput } from './goal-view'
import styles from './goals.module.scss'

type GoalsScreenProps = {
  feasibilityContext?: FeasibilityContext
  goals: readonly GoalView[]
  onSave: (fields: GoalFields, id?: string) => Promise<void>
  onArchive: (id: string, archived: boolean) => Promise<void>
  initialDialog?: 'create'
  initialEditor?: GoalView | 'create'
  onEditorClose?: () => void
  onDelete?: (id: string) => Promise<void>
  onCreate?: () => void
  onEdit?: (id: string) => void
  onStartAssessment?: (id: string) => Promise<void>
}

const tabs = ['Active', 'Achieved', 'Archived'] as const

export function GoalsScreen({
  goals,
  onSave,
  onArchive,
  initialDialog,
  initialEditor,
  onEditorClose,
  onDelete,
  onCreate,
  onEdit,
  feasibilityContext,
  onStartAssessment,
}: GoalsScreenProps) {
  const [tab, setTab] = useState<(typeof tabs)[number]>('Active')
  const [filter, setFilter] = useState<'ALL' | GoalType>('ALL')
  const [editor, setEditor] = useState<GoalView | 'create' | null>(
    initialEditor ?? initialDialog ?? null,
  )
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState<GoalView | null>(null)
  const inTab = goals.filter((goal) => {
    const status = goalStatus(goal)
    return tab === 'Active' ? status === 'ACTIVE' : status === tab.toUpperCase()
  })
  const visible = inTab.filter((goal) => filter === 'ALL' || goal.type === filter)

  async function archive(goal: GoalView) {
    if (pendingId) return
    setPendingId(goal.id)
    setError('')
    try {
      await onArchive(goal.id, !goal.archived)
    } catch {
      setError(
        `Your goal could not be ${goal.archived ? 'restored' : 'archived'}. Please try again.`,
      )
    } finally {
      setPendingId(null)
    }
  }

  async function startAssessment(goal: GoalView) {
    if (pendingId || !onStartAssessment) return
    setPendingId(goal.id)
    setError('')
    try {
      await onStartAssessment(goal.id)
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The assessment could not be started. Please try again.',
      )
    } finally {
      setPendingId(null)
    }
  }

  return (
    <section className={styles.screen} aria-labelledby="goals-title">
      <header className={styles.header}>
        <div>
          <h1 id="goals-title">Goals</h1>
          <p>Define what you want to achieve.</p>
        </div>
        <Button onClick={() => (onCreate ? onCreate() : setEditor('create'))}>
          <Plus size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
          New goal
        </Button>
      </header>
      <div className={styles.tabs} role="tablist" aria-label="Goal status">
        {tabs.map((label, index) => (
          <button
            key={label}
            id={`goal-tab-${label}`}
            type="button"
            role="tab"
            aria-selected={tab === label}
            aria-controls="goal-status-panel"
            tabIndex={tab === label ? 0 : -1}
            onClick={() => {
              setTab(label)
              setError('')
            }}
            onKeyDown={(event) => {
              const next =
                event.key === 'ArrowRight'
                  ? (index + 1) % tabs.length
                  : event.key === 'ArrowLeft'
                    ? (index + tabs.length - 1) % tabs.length
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? tabs.length - 1
                        : null
              if (next === null) return
              event.preventDefault()
              const button = event.currentTarget.parentElement?.querySelectorAll('button')[next]
              button?.focus()
              button?.click()
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="goal-status-panel" aria-labelledby={`goal-tab-${tab}`} tabIndex={0}>
        <div className={styles.toolbar}>
          <p aria-live="polite">
            {visible.length} {tab.toLowerCase()} {visible.length === 1 ? 'goal' : 'goals'}
          </p>
          <div className={styles.typeFilter}>
            <Select<'ALL' | GoalType>
              id="goal-type-filter"
              label="Goal type"
              value={filter}
              options={[{ value: 'ALL', label: 'All goal types' }, ...goalTypes]}
              onChange={setFilter}
            />
          </div>
        </div>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        {visible.length ? (
          <div className={styles.grid}>
            {visible.map((goal) => {
              const definition = goalTypes.find((type) => type.value === goal.type)!
              const Icon = definition.icon
              const status = goalStatus(goal)
              let offersAssessment = false
              if (feasibilityContext && !goal.archived && !goal.progress?.achieved) {
                try {
                  offersAssessment =
                    evaluateGoalFeasibility(goalInput(goal), {
                      ...feasibilityContext,
                      constraints: undefined,
                    }).assessmentRecommendation === 'optional_easy_session'
                } catch {
                  offersAssessment = false
                }
              }
              return (
                <Card
                  as="article"
                  className={styles.goalCard}
                  key={goal.id}
                  aria-labelledby={`goal-${goal.id}`}
                >
                  <div className={styles.cardHeader}>
                    <span className={styles.goalIcon}>
                      <Icon size={20} strokeWidth={2} aria-hidden="true" focusable="false" />
                    </span>
                    <div className={styles.cardTitle}>
                      <h2 id={`goal-${goal.id}`}>{goal.name}</h2>
                      <p>{definition.label} goal</p>
                    </div>
                    <Badge
                      tone={
                        status === 'ARCHIVED'
                          ? 'neutral'
                          : status === 'ACHIEVED'
                            ? 'success'
                            : 'info'
                      }
                    >
                      {statusLabels[status]}
                    </Badge>
                  </div>
                  <GoalProgressContent goal={goal} />
                  <div className={styles.metadata}>
                    {(goal.type === 'VOLUME' || goal.type === 'CONSISTENCY') && (
                      <span>Per {goal.measurementWindow.toLowerCase()}</span>
                    )}

                    {(goal.type === 'PERFORMANCE' || goal.type === 'COMPLETION') && (
                      <span>{goal.distanceKm} km</span>
                    )}
                    <span>
                      <Target size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                      {goal.surface.charAt(0) + goal.surface.slice(1).toLowerCase()}
                    </span>
                    {goal.elevationGainM && (
                      <span>
                        <Mountain size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                        {goal.elevationGainM} m gain
                      </span>
                    )}
                  </div>
                  <footer className={styles.cardActions}>
                    {offersAssessment &&
                      (onStartAssessment ? (
                        <Button
                          onClick={() => void startAssessment(goal)}
                          variant="secondary"
                          size="compact"
                          className={`${styles.cardAction} ${styles.editAction}`}
                          loading={pendingId === goal.id}
                          disabled={!!pendingId}
                        >
                          Start with assessment
                        </Button>
                      ) : (
                        <ButtonLink
                          href={`/training/plan/new?goalId=${goal.id}`}
                          variant="secondary"
                          size="compact"
                          className={`${styles.cardAction} ${styles.editAction}`}
                        >
                          Start with assessment
                        </ButtonLink>
                      ))}
                    {!goal.archived && !goal.progress?.achieved && (
                      <Button
                        variant="secondary"
                        size="compact"
                        className={`${styles.cardAction} ${styles.editAction}`}
                        disabled={pendingId !== null}
                        onClick={() => (onEdit ? onEdit(goal.id) : setEditor(goal))}
                        aria-label={`Edit ${goal.name}`}
                      >
                        <Pencil size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                        Edit
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="compact"
                      className={`${styles.cardAction} ${styles.archiveAction}`}
                      disabled={pendingId !== null}
                      loading={pendingId === goal.id}
                      onClick={() => void archive(goal)}
                      aria-label={`${goal.archived ? 'Restore' : 'Archive'} ${goal.name}`}
                    >
                      {goal.archived ? (
                        <RotateCcw size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                      ) : (
                        <Archive size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                      )}
                      {goal.archived ? 'Restore' : 'Archive'}
                    </Button>
                    {onDelete && (
                      <Button
                        variant="secondary"
                        size="compact"
                        className={`${styles.cardAction} ${styles.deleteAction}`}
                        onClick={() => setDeleting(goal)}
                        disabled={pendingId !== null}
                        aria-label={`Delete ${goal.name}`}
                      >
                        <Trash2 size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                        Delete
                      </Button>
                    )}
                  </footer>
                </Card>
              )
            })}
          </div>
        ) : (
          <Card className={styles.empty}>
            <Target size={20} strokeWidth={2} aria-hidden="true" focusable="false" />
            <h2>
              {filter !== 'ALL'
                ? 'No matching goals'
                : tab === 'Archived'
                  ? 'No archived goals'
                  : tab === 'Achieved'
                    ? 'No achieved goals yet'
                    : 'Your next goal starts here'}
            </h2>
            <p>
              {filter !== 'ALL'
                ? 'Choose another goal type to see more goals.'
                : tab === 'Archived'
                  ? 'Goals you archive will appear here. You can restore them anytime.'
                  : tab === 'Achieved'
                    ? 'Goals appear here when qualifying activities meet their targets.'
                    : 'Create a goal for your next race, a personal best, or a regular running habit.'}
            </p>
            {filter !== 'ALL' ? (
              <Button variant="secondary" onClick={() => setFilter('ALL')}>
                Show all goal types
              </Button>
            ) : (
              tab === 'Active' && (
                <Button onClick={() => (onCreate ? onCreate() : setEditor('create'))}>
                  Create your first goal
                </Button>
              )
            )}
          </Card>
        )}
      </div>
      {editor && (
        <GoalForm
          feasibilityContext={feasibilityContext}
          initial={editor === 'create' ? undefined : editor}
          onClose={() => {
            setEditor(null)
            onEditorClose?.()
          }}
          onSave={(fields) => onSave(fields, editor === 'create' ? undefined : editor.id)}
        />
      )}
      {deleting && onDelete && (
        <ConfirmDialog
          open
          title="Delete goal?"
          description={`Permanently delete “${deleting.name}”? This cannot be undone. Goals used by a plan draft can be archived instead.`}
          confirmText="Delete goal"
          variant="destructive"
          pending={pendingId === deleting.id}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            setPendingId(deleting.id)
            try {
              await onDelete(deleting.id)
              setDeleting(null)
            } catch {
              setDeleting(null)
              setError(
                'This goal could not be deleted. If it is used by a plan draft, archive it instead.',
              )
            } finally {
              setPendingId(null)
            }
          }}
        />
      )}
    </section>
  )
}
