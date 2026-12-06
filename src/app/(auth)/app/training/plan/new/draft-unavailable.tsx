import { BackLink } from '@/components/ui/BackLink'
import { Card } from '@/components/ui/Card'
import styles from './plan-wizard.module.scss'

export function DraftUnavailable() {
  return (
    <main className={styles.screen}>
      <Card className={styles.stack}>
        <h1>Draft unavailable</h1>
        <p>
          This draft has changed or cannot continue. Return to Plans to choose a draft or download
          its recovery copy.
        </p>
        <BackLink href="/app/plans">Back to Plans</BackLink>
      </Card>
    </main>
  )
}
