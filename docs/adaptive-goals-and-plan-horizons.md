# Deadline-free Goals and adaptive Plans (RUN-100)

This supersedes the Goal-date and fixed macro-end assumptions in RUN-32/33/34/37/97/98/91/99. Goals describe outcomes. Plans own real workout dates and optional confirmed event constraints. An estimated horizon never promises a ready-by date.

## Goals and progress

The active strict Goal input rejects `targetDate`. Distances, performance target times, surfaces, elevation targets and automatic naming remain canonical. Performance Goals require a target time so achievement has an explicit criterion. Legacy Performance Goals without one remain readable and editable, but planning is blocked until the owner confirms a target; no migration invents one. A Goal's creation timestamp is its measurement anchor; editing it or creating another Plan does not reset that anchor.

- Completion: an eligible recorded run reaches the distance and elevation target on the requested surface, regardless of calendar deadline.
- Performance: a qualifying whole run reaches the distance and target elapsed time; shorter runs and guessed splits cannot establish achievement.
- Volume: use the selected athlete-local calendar week (Monday start), month or year, clipped to the exact Goal creation instant. The visible `from`/`through` dates describe the local accumulation dates. Earlier lifetime runs, uncertain duplicates, future activities and other owners' runs are excluded. The window continues to be evaluated without a terminal Goal date.
- Consistency: `targetCount` is 1–7 runs/week, `measurementWindow` is WEEK and `durationWeeks` is explicitly 2–104 weeks. Start on the first athlete-local Monday on or after Goal creation. Count distinct eligible running days in fully elapsed weeks. Achievement requires the requested number of consecutive successful weeks; a failed week resets the streak. One successful week never establishes an eight-week habit. After the full streak is observed, later weeks do not erase that evidence.

Legacy consistency definitions without a duration, with monthly/yearly counts, or counts above seven stay readable. Their achievement is unavailable until the owner edits the Goal and confirms a weekly frequency and duration. No migration invents that decision. Owner-scoped reads expose this repair requirement.

RUN-101 enforces the immutable `Goal.createdAt` boundary for every goal type in both the owner-scoped activity query and the shared evaluator. An activity's actual `startedAt` must be at or after that instant, including on the same local day or Monday; import time and FIT enrichment never expand eligibility. Activities are deduplicated by ID independently for each goal, so one eligible run may satisfy multiple goals. Historical activities remain available to assessment and planning.

Goal status and achievement are derived on each owner-scoped read; there are no stored Goal achievement flags to backfill. Deploying this evaluator corrects false Achieved cards on the next read, preserves achievements backed by eligible evidence and leaves user archives intact. Existing Goals have non-null database creation timestamps. If an external/legacy record lacks a valid boundary, the evaluator reports no achievement and no tracking period; it never invents a timestamp. Plan lifecycle reconciliation uses the same evaluator and can correct false completion metadata on the next owner-scoped Plan read, while preserving approved revisions, canceled Plans and activity records. No schema/data migration or Garmin request is required.

## Plan constraints and lifecycle

The real Plan start is preserved on refresh, including when the draft originally had no explicit start constraint. Only the initial approved response establishes that date. Plan achievement uses the approved revision's measurement timezone; later profile timezone edits cannot regroup its recorded evidence or reopen it. Ordinary Goal progress still follows the athlete's current timezone preference.

The existing wizard offers “Prepare for a dated race or event” for completion/performance objectives. Its date input starts hidden. `eventDate` is an optional Plan constraint, persisted on the draft and then in each immutable approved revision's constraints. It is never derived from Goal metadata. Applying a legacy date requires a separate explicit button click. A new or refresh draft can revise this constraint without modifying approved history.

The RUN-97 shared feasibility evaluation uses only this confirmed event date for deadline rules. No event means no deadline-specific blocking. Performance sanity limits, weekly schedule capacity, known-novice progression and current-load checks still apply. Unknown history is not novice evidence. The detailed 14–28-local-day window must fit any confirmed event constraint; changing/clearing it requires a fresh export. Event dates and workouts remain date-only values in the athlete's explicit IANA timezone.

Completion, Performance and Volume Plans complete automatically when visible owner-scoped activities achieve the approved Goal objective. Workout checkmarks, completing a detailed block, an elapsed event date and estimated horizons do not establish achievement. Volume checks each calendar measurement period since the Goal anchor independently, including past periods when the athlete returns later; distances from different weeks/months/years are never combined. Completed outcomes retain their observed period across calendar rollover and are re-evaluated if the evidence is corrected or removed.

Consistency Plans end after the approved Duration in calendar weeks from the original Plan start, in its approved timezone, whether or not the weekly target was met. Updating the detailed block does not restart this clock. Goal achievement remains a separate result. Legacy consistency Plans without an explicit Duration need owner repair; a legacy Goal deadline is never substituted.

The athlete can view, update or cancel a Plan. There is no manual completion command, including through stale clients or direct Server Action requests. These rules apply to both legacy and adaptive Plans without rewriting immutable snapshots. Unsupported manual completion metadata is reconciled against evidence on the next owner-scoped read. Repeated Plans can use the same Goal without replacing earlier revisions. Ending a Plan makes no provider calls; remote cleanup requires its own explicit choice.

## Manual exchange version 2

Open-ended adaptive reminders become due seven local days before the current detailed block ends. That block end is an update-by date, not a terminal strategy horizon. Automatically completed Plans with published workouts retain the explicit future-workout cleanup action in Past; completion itself makes no provider request.

New exports use numeric `schemaVersion: 2`. Canonical workout definitions and training-context contracts remain version 1. Zod is authoritative; generated v2 JSON Schemas and synthetic initial/refresh packages live in `docs/fixtures/plan-exchange-v2/` and are checked by `pnpm contracts:generate`.

`macroPlan` contains a real strategy `startDate`, narrative, ordered readiness stages, nullable `estimatedHorizon: { minWeeks, maxWeeks }`, `confidence` and explicit `unknowns`. Each phase has `label`, `notes`, nullable `estimatedDuration` in weeks and `readinessCriteria`. New strategies reject calendar phase dates, `macroPlan.endDate`, invented event fields, unsupported high-confidence estimates and numeric estimates with unknown readiness. Insufficient evidence can produce “Estimate unavailable” and coarse readiness guidance. Detailed windows and individual sessions retain concrete dates.

Update Plan proposes a new immutable revision on the same Plan. It may revise phase estimates as assessment and manually synced observations improve. Explicit create/update/cancel operations, stable identities, optimistic versions, latest-request checks and completed/locked/past-session protections remain enforced. An unchanged privacy projection preserves the original saved narrative; a real adaptive-strategy change is reviewed and saved as new revision content. No provider call is made during export, import, validation or approval. Save and explicit Publish remain separate.

Version 1 request/response files retain their version-aware reader and legacy semantic validation. Their dated Goal and macro fields are historical evidence only and never become event constraints. Approved snapshots, requests and revision memberships are not rewritten. Legacy browser drafts retain response text, schedule and consent but discard cached v1 export artifacts so the owner can issue a fresh v2 request in the same draft. Server approval of a v1 request requires that reissue; the old response stays downloadable for recovery. Stale requests cannot authorize mutations.

## Migration and deployment

Apply `20261207000000_run100_adaptive_horizons` before deploying the new application:

1. Verify the intended database tier using the existing guarded release runbook; preserve the normal backup and migration-role requirements.
2. Add nullable `goals.duration_weeks`, `plan_drafts.event_date` and `training_plans.completion_source`, with range/allowlist checks. Mark previously completed Plans AUTO; their previous implementation completed them automatically.
3. Expand exchange-request and revision-snapshot version checks to accept 1 or 2. Keep database immutability triggers and owner-compatible foreign keys.
4. Retain nullable `goals.target_date` for legacy evidence only. There is no date conversion, Goal/phase retiming, snapshot rewrite or destructive backfill.
5. Generate Prisma Client and deploy the application. Roll forward if possible: an older application cannot read v2 strategies. Rolling back application code after v2 writes requires an operator-reviewed compatibility plan; never “repair” immutable snapshots in place.

The expanded nullable fields are compatible with the old writer during the migration-first deployment interval. Review RUN-94 date-only formatting and RUN-95 loading-state coverage for these changed feature screens. No shared UI primitive, provider adapter or automatic Garmin sync is introduced.
