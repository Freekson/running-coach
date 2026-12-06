import Link from 'next/link'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState, LoadingState } from '@/components/ui/States'
import type { PlansOverview } from '@/lib/plans-overview'
import { DraftRecovery } from './draft-recovery'
import { BrowserDraftLink } from './browser-draft-link'
import styles from './plans.module.scss'

export function PlansScreen({
  data,
  ownerId,
  loading = false,
}: {
  data?: PlansOverview
  ownerId?: string
  loading?: boolean
}) {
  return (
    <main className={styles.screen}>
      <header className={styles.header}>
        <div>
          <h1>Plans</h1>
          <p>Build your training plan and manage its next weeks.</p>
        </div>
        {!loading && <ButtonLink href="/app/training/plan/new">Create plan</ButtonLink>}
      </header>
      {loading ? (
        <LoadingState label="Loading your plans…" />
      ) : !data ? (
        <Card className={styles.card}>
          <EmptyState
            title="Plans unavailable"
            description="Your plans could not be loaded. Saved drafts and approved revisions are preserved."
            action={
              <ButtonLink href="/app/plans" variant="secondary">
                Try again
              </ButtonLink>
            }
          />
        </Card>
      ) : (
        <>
          {ownerId && <BrowserDraftLink ownerId={ownerId} />}
          {!data.plans.length && !data.drafts.length && (
            <Card className={styles.card}>
              <EmptyState
                title="No plans yet"
                description="Create a plan for an existing goal or add a goal in the plan wizard."
              />
            </Card>
          )}
          {data.plans.length > 0 && (
            <section aria-labelledby="saved-plans-title" className={styles.screen}>
              <h2 id="saved-plans-title">Saved plans</h2>
              <ul className={styles.list}>
                {data.plans.map((plan) => (
                  <li key={plan.id}>
                    <Card as="article" className={styles.card}>
                      <h3>{plan.goalName}</h3>
                      <div>
                        <Badge tone={plan.revisionNumber ? 'success' : 'neutral'}>
                          {plan.revisionNumber ? 'Approved' : 'No approved version'}
                        </Badge>
                      </div>
                      <Link href={plan.archived ? '/app/goals' : `/app/goals/${plan.goalId}/edit`}>
                        Goal: {plan.goalName}
                        {plan.archived ? ' (archived)' : ''}
                      </Link>
                      {plan.revisionNumber && <p>Latest version: {plan.revisionNumber}</p>}
                      {plan.detailWindow && (
                        <p>
                          Scheduled weeks: {plan.detailWindow.startDate} –{' '}
                          {plan.detailWindow.endDate}
                        </p>
                      )}
                      <div className={styles.actions}>
                        {plan.revisionNumber && (
                          <>
                            <ButtonLink href={`/app/training/plan/${plan.id}`}>
                              View plan
                            </ButtonLink>
                            {!plan.archived && (
                              <ButtonLink
                                href={`/app/training/plan/refresh?planId=${plan.id}`}
                                variant="secondary"
                              >
                                Update plan
                              </ButtonLink>
                            )}
                            <ButtonLink
                              href={`/app/training/plan/${plan.id}#plan-history`}
                              variant="secondary"
                            >
                              Plan history
                            </ButtonLink>
                          </>
                        )}
                      </div>
                      {plan.revisionNumber && (
                        <p className={styles.muted}>
                          Open the plan to review publication to Intervals.icu. Saving a plan does
                          not publish it.
                        </p>
                      )}
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.drafts.length > 0 && (
            <section aria-labelledby="plan-drafts-title" className={styles.screen}>
              <h2 id="plan-drafts-title">Saved drafts</h2>
              <ul className={styles.list}>
                {data.drafts.map((draft) => (
                  <li key={draft.id}>
                    <Card as="article" className={styles.card}>
                      <h3>{draft.goalName}</h3>
                      <p>
                        {draft.state === 'VALIDATED'
                          ? 'Ready for review'
                          : draft.state === 'GENERATED'
                            ? 'Generated draft'
                            : 'Draft'}
                        {draft.planId ? ' · Plan update' : ''}
                      </p>
                      {!draft.resumable && (
                        <p>
                          This draft cannot safely continue against the current goal or plan.
                          Download it to recover your work, then choose a current plan or goal.
                        </p>
                      )}
                      <div className={styles.actions}>
                        {draft.resumable && (
                          <ButtonLink
                            href={
                              draft.planId
                                ? `/app/training/plan/refresh?planId=${draft.planId}`
                                : `/app/training/plan/new?goalId=${draft.goalId}`
                            }
                          >
                            Continue draft
                          </ButtonLink>
                        )}
                        <DraftRecovery id={draft.id} json={draft.recoveryJson} />
                      </div>
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  )
}
