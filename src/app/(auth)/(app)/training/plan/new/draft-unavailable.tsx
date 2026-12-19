import { BackLink } from '@/components/ui/BackLink'
import { Card } from '@/components/ui/Card'
import styles from './plan-wizard.module.scss'
import { DraftApprovalRecovery } from './draft-approval-recovery'

export function DraftUnavailable({
  ownerId,
  draftId,
  goalId,
  planId,
}: {
  ownerId?: string
  draftId?: string
  goalId?: string
  planId?: string
}) {
  return (
    <main className={styles.screen}>
      <Card className={styles.stack}>
        <h1>Draft unavailable</h1>
        <p>
          This draft has changed or cannot continue. Return to Plans to choose a draft or download
          its recovery copy.
        </p>
        {ownerId && draftId && (
          <DraftApprovalRecovery
            ownerId={ownerId}
            draftId={draftId}
            goalId={goalId}
            planId={planId}
          />
        )}
        <BackLink href="/plans">Back to Plans</BackLink>
      </Card>
    </main>
  )
}
