# Plan lifecycle (RUN-99)

Plans are ACTIVE until canceled explicitly or completed automatically from recorded workouts. There is no manual plan-completion command. Completion does not set goal achievement. The goal, actual activities, approved revisions, and canonical workout definitions remain intact; another plan may use the same goal.

Completed and canceled plans appear in Past, retain version history and downloads, and reject refresh, draft approval, calendar edits, and ordinary publication. Future prescriptions and reminders disappear. Past calendar prescriptions remain read-only with the plan outcome, and recorded activities remain on their actual local dates.

Draft deletion checks the authenticated owner and expected draft version. Approved source drafts cannot be deleted. A refresh draft can be deleted without changing its approved parent. Browser copies use owner-scoped keys, compare-and-delete, same-window/storage events and a deletion tombstone so an older wizard tab cannot resurrect a deleted server draft. Browser copies on another device remain recoverable; the server rejects their deleted or terminal draft before mutation.

## Automatic completion and Plans layout

Plans uses compact cards with separate View, Update, History and Cancel actions. Drafts use one row per logical draft, merging matching browser/server copies, with Continue, Download and confirmed Delete actions.

Completion requires at least one required workout, every required workout genuinely completed, and the union of this plan's immutable approved detail windows covering the entire macro period without gaps. Approving the last block out of order does not complete weeks that were never detailed. Adjacent and overlapping blocks, including approved rest days, count toward coverage. A completed early 2-4 week block, an elapsed date, a lock, a skipped workout or an empty plan is insufficient. Replaced cancellation tombstones are excluded; skipped sessions still prevent completion. No goal achievement, AI generation, publication or remote removal is inferred.

Continue draft identifies the exact persisted draft, goal and optional parent plan. The server validates the owner, active parent and current base revision before rendering or reopening it; unavailable selections never fall back to another draft. Browser responses are restored only for that draft's current version. Per-draft/version browser keys preserve other drafts and older-version recovery copies; saved generated server content remains downloadable. No schema migration or revision rewrite is needed for these checks.

The server reconciles lifecycle metadata in the outcome/approval transaction and when opening owner-scoped plan views, covering existing records and other devices. Correcting an activity association or deleting imported completion evidence can return COMPLETED to ACTIVE. This preserves the approved pointer, revision snapshots, history locks and recorded activities. CANCELED never reopens automatically. Ordinary commands still reject updates/publication while a plan is completed or canceled.

## Remote cleanup

Ending a plan makes no provider calls by itself. An unchecked-by-default choice, or a later explicit removal confirmation in Past, authorizes removal of that plan's published future, uncompleted, unlocked sessions from Intervals.icu. The existing publication outbox keeps stable external IDs, leases and write reconciliation. A terminal-only reader produces cancellation payloads without editing approved snapshots. Uncertain earlier writes must be reconciled before cancellation; completed, locked and athlete-local today/past sessions never receive new removal writes.

Disconnection, failure or uncertain outcomes leave cleanup pending. Only the athlete's Retry action resumes it. No background runner or automatic Garmin sync is added. Provider removal does not verify downstream Garmin Connect or watch receipt.

## Migration and deployment

`20261206090000_run99_plan_lifecycle` adds the PlanStatus enum, ACTIVE default, nullable ending/cleanup metadata, owner/status/date index and lifecycle constraints. Existing rows remain ACTIVE; no athlete data or revisions are rewritten. The terminal guard prevents stale application instances from changing the outcome, ending timestamp or approved pointer after ending.

`20261206093000_run99_automatic_completion` updates only the terminal guard function: it allows COMPLETED to return to ACTIVE with the same approved pointer and a cleared ending timestamp after outcome reconciliation. CANCELED remains irreversible, and terminal approved pointers cannot change. It has no data backfill, new columns or destructive table operations; existing owner plans are reconciled when accessed. For rollback, restore the previous guard only after rolling back automatic completion and draining corrections; prefer a forward fix.

Apply both migrations before deploying this code, using the existing direct migration role and guarded release sequence in `database-operations.md`. The ALTER TABLE and index take locks; use the normal release window and backup policy. Development validation used the marked local PostgreSQL target and synthetic owners; the disposable recovery drill applies the full migration history to an empty database and checks dump/restore.

For an application rollback, leave the additive columns and guard in place and disable lifecycle controls. An older application does not understand terminal plans and must not serve scheduling/publication writes until forward-fixed; the pointer trigger alone cannot filter old readers. Prefer a forward fix. Do not reactivate terminal plans or remove their metadata as a rollback shortcut. Removing this migration requires a separately reviewed data-preserving migration after all application readers have moved off these columns. Production deployment and real Intervals.icu/Garmin behavior are operator verification steps.
