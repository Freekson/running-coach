# Standalone Workout Builder retired (RUN-92)

The standalone manual Workout Builder is outside the MVP. Training navigation is **Goals / Plans / Calendar / History**. Start AI-assisted plan creation from **Plans**, review the returned structured workouts, and explicitly approve a plan revision before publication.

The legacy authenticated `/app/workouts` bookmark redirects to `/app/plans`. Signed-out or expired sessions first pass through sign-in; unavailable accounts do not enter the app. The redirect does not create a draft, read athlete health data, construct a workout, download builder JSON or contact a provider. It cannot loop back to the removed editor. Future canonical-route migration (RUN-93) must preserve this destination behavior.

## Removed UI

The standalone editor, its string-based editing helpers, builder-only preview, fixtures, styles, stories and tests have no consumers outside the retired feature and were removed. Manual workout construction may be reconsidered after MVP. Plan request/response exchange, draft recovery, immutable revision downloads and private account exports remain separate supported workflows.

## Retained workout infrastructure

- `src/schemas/workout-definition.v1.ts` and its versioned contract, JSON schema, fixtures and validation tests remain canonical.
- `src/lib/workout-estimate.ts` retains duration/distance estimates, repeat arithmetic and explicit unknown totals.
- `src/components/training/TrainingCalendar/workout-steps.tsx` renders the ordered steps and repeat groups used by generated-plan previews and workout details.
- `src/server/plans/` retains validated AI imports, immutable approval, calendar/history, completion and activity matching.
- `src/server/intervals/` retains mapping, publication outbox, retries, reconciliation and FIT/device verification. Provider acceptance never proves delivery to a Garmin watch.

No schema, provider contract, approved revision or athlete record is changed by retiring this UI. No database migration is required.
