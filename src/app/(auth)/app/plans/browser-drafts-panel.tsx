'use client'
import { useState, useSyncExternalStore } from 'react'
import { Play, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { EmptyState } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import {
  browserDrafts,
  browserDraftChanged,
  removeBrowserDrafts,
  type BrowserDraft,
} from './browser-drafts'
import { DraftRecovery } from './draft-recovery'
import { PlanIcon } from './plan-icon'
import type { PlansOverview } from '@/lib/plans-overview'
import type { LifecycleActions } from '@/lib/plan-lifecycle'
import styles from './plans.module.scss'
function subscribe(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(browserDraftChanged, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(browserDraftChanged, listener)
  }
}
type DraftRow = {
  key: string
  name: string
  json: string
  href?: string
  server?: PlansOverview['drafts'][number]
  copies: BrowserDraft[]
}
export function BrowserDraftsPanel({
  ownerId,
  drafts,
  actions,
  onChanged,
  onDeleted,
}: {
  ownerId?: string
  drafts: PlansOverview['drafts']
  actions?: LifecycleActions
  onChanged?: () => void
  onDeleted?: (draftId: string) => void
}) {
  const notify = useToast()
  const snapshot = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return JSON.stringify(ownerId ? browserDrafts(localStorage, ownerId) : [])
      } catch {
        return 'unavailable'
      }
    },
    () => '[]',
  )
  const [deleting, setDeleting] = useState<DraftRow>()
  const [pending, setPending] = useState(false)
  const entries: BrowserDraft[] = snapshot === 'unavailable' ? [] : JSON.parse(snapshot)
  const rows: DraftRow[] = drafts.map((server) => {
    const copies = entries.filter((entry) => entry.draftId === server.id)
    return {
      key: server.id,
      name: server.goalName,
      server,
      copies,
      json: copies[0]?.raw ?? server.recoveryJson,
      href: server.resumable
        ? server.planId
          ? `/app/training/plan/refresh?planId=${server.planId}&draftId=${server.id}`
          : `/app/training/plan/new?goalId=${server.goalId}&draftId=${server.id}`
        : undefined,
    }
  })
  for (const entry of entries) {
    if (
      drafts.some((draft) => draft.id === entry.draftId) ||
      rows.some((row) =>
        row.copies.some((copy) =>
          entry.draftId ? copy.draftId === entry.draftId : copy.key === entry.key,
        ),
      )
    )
      continue
    rows.push({
      key: entry.key,
      name: entry.name,
      json: entry.raw,
      copies: entries.filter((copy) =>
        entry.draftId ? copy.draftId === entry.draftId : copy.key === entry.key,
      ),
      href: !entry.draftId
        ? entry.goalId
          ? `/app/training/plan/new?goalId=${encodeURIComponent(entry.goalId)}`
          : '/app/training/plan/new'
        : undefined,
    })
  }
  return (
    <section aria-labelledby="plan-drafts-title" className={styles.section}>
      <div className={styles.sectionHeading}>
        <h2 id="plan-drafts-title">Drafts</h2>
        <Badge aria-label={`${rows.length} drafts`}>{rows.length}</Badge>
      </div>
      {snapshot === 'unavailable' && (
        <p role="status">
          Browser draft storage is unavailable. Saved server drafts are listed below.
        </p>
      )}
      {!rows.length && snapshot !== 'unavailable' && (
        <EmptyState title="No drafts" description="Create a plan to start a draft." />
      )}
      <ul className={styles.list}>
        {rows.map((row) => (
          <li key={row.key}>
            <Card as="article" className={styles.draftRow}>
              <div className={styles.draftIdentity}>
                <PlanIcon type={row.server?.goalType} />
                <div className={styles.identityText}>
                  <h3>{row.name}</h3>
                  <p>
                    {!row.href
                      ? 'This draft cannot continue. Download a copy to recover your work.'
                      : row.copies.length
                        ? 'Draft saved in this browser.'
                        : row.server?.state === 'VALIDATED'
                          ? 'Ready for review.'
                          : 'Saved draft.'}
                  </p>
                </div>
              </div>
              <div className={styles.rowActions}>
                {row.href && (
                  <ButtonLink href={row.href}>
                    <Play size={18} strokeWidth={2} aria-hidden="true" />
                    Continue draft
                  </ButtonLink>
                )}
                <DraftRecovery id={row.server?.id ?? 'browser'} json={row.json} />
                {(!row.server || actions) && (
                  <Button
                    variant="secondary"
                    className={styles.dangerAction}
                    disabled={pending}
                    onClick={() => setDeleting(row)}
                  >
                    <Trash2 size={18} strokeWidth={2} aria-hidden="true" />
                    Delete draft
                  </Button>
                )}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {deleting && (
        <ConfirmDialog
          open
          variant="destructive"
          title={`Delete "${deleting.name}"?`}
          description="The unsaved or generated plan content will be lost. Its goal and any approved plan stay unchanged."
          confirmText="Delete draft"
          pending={pending}
          onClose={() => setDeleting(undefined)}
          onConfirm={async () => {
            if (pending) return
            setPending(true)
            try {
              const server = deleting.server
              if (server) {
                if (!actions) return
                const result = await actions.onDelete({
                  draftId: server.id,
                  expectedVersion: server.version,
                  confirm: true,
                })
                if (!result.success) {
                  notify('error', result.error)
                  return
                }
                onDeleted?.(server.id)
              }
              try {
                if (ownerId)
                  removeBrowserDrafts(
                    localStorage,
                    ownerId,
                    deleting.copies,
                    server?.id ?? deleting.copies[0]?.draftId,
                  )
              } catch (error) {
                if (!server) throw error
                setDeleting(undefined)
                onChanged?.()
                notify(
                  'warning',
                  'The saved draft was deleted. Browser storage could not be updated; reload Plans to recover its local copy.',
                )
                return
              }
              setDeleting(undefined)
              onChanged?.()
              notify('success', 'Draft deleted.')
            } catch {
              notify(
                'error',
                'The draft could not be deleted. Reload Plans to check its saved copy.',
              )
            } finally {
              setPending(false)
            }
          }}
        />
      )}
    </section>
  )
}
