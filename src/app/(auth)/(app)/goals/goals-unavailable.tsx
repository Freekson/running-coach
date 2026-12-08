import { ButtonLink } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/States'
import styles from './goals.module.scss'

export function GoalsUnavailable() {
  return (
    <main className={styles.screen}>
      <header className={styles.header}>
        <h1>Goals</h1>
      </header>
      <EmptyState
        title="Goals unavailable"
        description="Please try again. Your saved goals have not changed."
        action={
          <ButtonLink href="/goals" variant="secondary">
            Try again
          </ButtonLink>
        }
      />
    </main>
  )
}
