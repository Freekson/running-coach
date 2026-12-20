'use client'

import { useId, useState, useTransition } from 'react'
import { CalendarClock, Clock, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { useToast } from '@/components/ui/Toast'
import type { PlanReminder, PlanReminderCommand, PlanReminderResult } from '@/lib/plan-reminders'
import { formatLocalDate } from '@/lib/local-date-format'
import { useBrowserLocale } from '@/lib/use-browser-locale'
import styles from './plan-reminders.module.scss'
import { PlanReminderLink } from './plan-reminder-link'

export function PlanReminderBanner({
  reminder,
  onRespond,
}: {
  reminder: PlanReminder
  onRespond: (command: PlanReminderCommand) => Promise<PlanReminderResult>
}) {
  const locale = useBrowserLocale()
  const titleId = useId()
  const notify = useToast()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [completed, setCompleted] = useState(false)
  const detailEndDate = formatLocalDate(reminder.detailEndDate, locale)

  function respond(action: PlanReminderCommand['action']) {
    setError(null)
    startTransition(async () => {
      try {
        const result = await onRespond({
          planId: reminder.planId,
          fingerprint: reminder.fingerprint,
          action,
        })
        if (!result.success) {
          setError(result.error)
          return
        }
        setCompleted(true)
        // The server-filtered banner can unmount before this action resolves.
        // Both the toast and main landmark belong to the stable root layout.
        notify(
          'success',
          action === 'dismiss'
            ? 'Reminder dismissed for this saved version.'
            : 'Reminder snoozed for 24 hours.',
          `plan-reminder:${reminder.fingerprint}`,
        )
        document.getElementById('main-content')?.focus({ preventScroll: true })
      } catch {
        setError('The reminder could not be saved. Please try again.')
      }
    })
  }

  if (completed) return null

  return (
    <Card
      as="section"
      className={styles.banner}
      aria-labelledby={titleId}
      aria-busy={pending || undefined}
    >
      <div className={styles.layout}>
        <span className={styles.icon} aria-hidden="true">
          <CalendarClock size={28} strokeWidth={2} focusable="false" />
        </span>
        <span className={styles.divider} aria-hidden="true" />
        <div className={styles.copy}>
          <h2 id={titleId}>
            {reminder.goalName}:{' '}
            {reminder.nextAction === 'refresh' ? (
              <>
                Your approved plan {reminder.exhausted ? 'ended' : 'ends'} on{' '}
                <time dateTime={reminder.detailEndDate}>{detailEndDate}</time>.
              </>
            ) : (
              'Review your remaining training days'
            )}
          </h2>
          <p>
            {reminder.nextAction === 'refresh'
              ? 'Update it to plan the next 2–4 weeks.'
              : 'Some days before this plan ends still lack approved detail. A 14-day future update no longer fits. Review the plan and goal before deciding how to cover the remaining days.'}
          </p>
        </div>
        <div className={styles.actions}>
          <Button
            variant="secondary"
            size="compact"
            className={styles.remindAction}
            disabled={pending}
            onClick={() => respond('snooze')}
          >
            <Clock size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            Remind me later
          </Button>
          <PlanReminderLink
            href={
              reminder.nextAction === 'refresh'
                ? `/training/plan/refresh?planId=${reminder.planId}`
                : `/training/plan/${reminder.planId}`
            }
            disabled={pending}
            variant="primary"
          >
            <RefreshCw size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
            {reminder.nextAction === 'refresh' ? 'Update plan' : 'Review plan'}
          </PlanReminderLink>
          <Button
            variant="secondary"
            size="compact"
            className={styles.dismissAction}
            aria-label="Dismiss reminder"
            title="Dismiss reminder"
            disabled={pending}
            onClick={() => respond('dismiss')}
          >
            <X size={20} strokeWidth={2} aria-hidden="true" focusable="false" />
          </Button>
        </div>
      </div>
      {pending && <p role="status">Saving reminder preference…</p>}
      {error && <p role="alert">{error}</p>}
    </Card>
  )
}
