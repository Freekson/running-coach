# Training calendar (RUN-31)

`/calendar` lives in the authenticated app shell and Training navigation.
It opens in month view by default and supports Monday-based weeks, previous/next navigation and Today. Explicit week and month links retain their chosen view.
The main calendar, Create Plan Step 3 and saved revision history share
`src/components/training/TrainingCalendar/`. Week/Month uses the shared
`SegmentedControl` with Arrow/Home/End keyboard selection. Navigation and the
visible period form one toolbar; desktop weekday headers align with equal-height
cells within each row. Narrow screens and 200% zoom reflow into full-width days.
Only Today receives an accent outline; its date has no separate fill or Today label.
There is no selected-day highlight. Other-month dates remain muted. Day cells
use small muted dates in the upper-right corner. Rest/recovery uses a centered
moon icon with an accessible label instead of repeated text. Empty days remain
quiet; only days inside a detail window can be marked rest/recovery.
Session cards show name, sport, estimated duration and status. Opening a card
reveals canonical steps (including repeat groups) in the shared accessible Dialog.
Move actions and moved-from history appear only in that dialog. Opening Move
closes the details dialog before displaying the date form. Displayed dates use
the browser locale, including the move form; date-only values retain their
original day and ISO storage independently of the device timezone.
Calendar summaries show only complete time/distance estimates; unavailable or
partial totals are omitted instead of displaying technical placeholders or
presenting a subtotal as a full workout. Canonical steps remain available in the
details. Timezone identifiers are retained in stored data and snapshot exports,
but are not repeated in calendar, preview or history descriptions.
Initial loading, browser timezone resolution and period transitions show the same
responsive calendar skeleton, including the destination month's padded day count.
Transitions retain the disabled navigation toolbar and replace stale session cards
with placeholders. Revision history also uses a calendar loading boundary.
Loading announcements are available to screen readers without visible status text;
the skeleton pulse respects reduced-motion preferences.
The preview and history calendars accept no mutation callbacks; their navigation
and details stay local and do not approve, move or publish sessions. Saved
memberships outside a revision's current detail window remain navigable.
Multiple sessions on one date remain independent stable workout identities.
The page and every move action verify the current session; ADMIN has the same
private-data restrictions as USER.

## Dates and calendar reads

`src/lib/training-calendar.ts` performs date-only arithmetic using UTC as a
calendar arithmetic container. A scheduled date is never interpreted as the
instant a workout starts. The existing `PlanRevisionWorkout.scheduledDate`
PostgreSQL DATE and explicit IANA `timezone` remain authoritative. Profile
timezone changes, travel and DST cannot relocate date-only prescriptions.
An explicit profile timezone determines Today and the default displayed month.
Otherwise the calendar uses the browser's validated IANA timezone, passed through
the existing timezone cookie; UTC is only the last-resort fallback. On a first
visit the calendar waits for browser detection and refreshes the server read,
so it does not present a temporary UTC month as the athlete's local calendar.
The browser hint never supplies an owner or changes persisted session dates.
Calendar navigation accepts years 1900–9998, leaving room for padded weeks and
activity-query margins. The range helper validates this boundary independently
and caps generated weeks/months at 7/42 days. Month-end arithmetic avoids
JavaScript's special treatment of constructor years 0–99.

`src/server/plans/calendar.ts` reads the owner's current approved revisions in
a consistent transaction. It validates stored canonical definitions and maps
planned, completed, missed, canceled, locked and moved states into a small
serializable view. Current-day sessions remain planned until the following
local day. Move labels use revision history and survive subsequent edits to
other sessions. A day with no active prescription or activity is labeled
rest/recovery only inside an approved detail window. Outside that window,
including gaps in the macro strategy, the calendar says no sessions scheduled.
An unlinked activity never implicitly completes a planned session.

Saved Activities use the athlete's preferred timezone, or the validated browser
fallback, consistently with Activity History and Dashboard (RUN-94). Recorded
source timezone and absolute instants remain unchanged. Linked activity details appear with their completed workout.
When an activity happened on a different local date, it also appears on its
actual date as a **Linked activity**, including when its prescription is outside
the visible week. Only a same-day representation is deduplicated. Actual linked
activity days therefore cannot become false rest days. The existing activity visibility
policy preserves saved Garmin records after disconnect and excludes unverified
or replaced provider accounts. Calendar rendering and rescheduling call no
external API and require neither provider credentials nor a live connection.

## Explicit session moves

`rescheduleCalendarWorkout(owner, input)` accepts a plan ID, expected current
revision ID, stable workout ID, destination local date and explicit timezone.
The server derives the owner from the verified session. The dialog exposes only
**New date** and **Save changes**. The explicitly moved session uses the athlete's
resolved timezone for both destination validation and its new membership, so a
move to Today remains planned even when the original timezone is a day ahead.
The server prefers the profile timezone, then the validated browser hint, with
the submitted session timezone as a fallback for older callers. Reading the
calendar does not convert legacy sessions.

Moves may target today or a future date within the approved detail window.
Unlocked current-day sessions may move; dates already past in the original
session timezone remain protected. Completed, locked and
canceled sessions cannot move. Extending the detail window requires the
existing plan refresh workflow.

Success uses the shared five-second Toast and refreshes the visible calendar.
Date/bounds and revision-conflict errors stay beside the form; backend failures
use actionable error Toasts. No move triggers inbound sync or publication.

The move transaction copies the approved strategy and constraints into an
existing-model source draft, appends a full immutable revision, changes only
the selected membership's date/timezone and advances the current pointer.
Its approved source draft contains only the moved session as the edit proposal.
The revision retains the full membership, including canceled history and all
completed/locked sessions. Historical membership therefore does not consume
the source draft's 200-workout proposal limit, even after repeated refreshes.
Membership rows remain the source of truth for each session's timezone;
the source draft retains the plan-level constraints. Definitions, unrelated
sessions, operational locks and all older approved snapshots stay unchanged.
Refresh preserves each existing identity's session timezone, including unchanged
echoed locked/completed sessions. Only new identities inherit the draft timezone.
Submitted timezone values remain runtime-validated. Destination dates and the
moved membership use the same resolved timezone while source history remains
protected in its stored session timezone.
The shared `appendApprovedRevision` persistence helper is also used by ordinary
plan approval. There is no parallel planning model or automatic publication.

Serializable transactions and an expected-pointer comparison serialize moves,
completion/locking and plan approvals. A stale request produces conflict
feedback and a reload action. A move to the same date and zone creates no new
revision. Validation, missing resources and unavailable accounts have safe
user-facing messages; database details are never returned.

## Workout status and manual skip

Calendar workout states are Planned, Completed, Missed, Canceled and Skipped.
Moved and Locked are separate facts. Provider delivery is independent of workout
status and never implies receipt on a Garmin watch.

Skip workout is available beside Move session in the details dialog for an
editable session. A separate confirmation appends an immutable approved revision;
the workout remains in membership with `cancelled: true`, and its ID is added to
`skippedWorkoutIds` in the existing revision snapshot JSON. No database schema
change or migration is needed. Older revisions remain unchanged. Refresh and
other calendar edits retain these IDs, and AI refresh cannot reactivate a skip.

The action derives ownership from the session, rejects foreign/nested resources,
stale revisions and past/completed/locked/canceled workouts, and blocks unresolved
provider writes. A published copy remains explicitly pending cancellation after
local skip. Review cancellation opens the existing owner-scoped publication
preview; a further explicit confirmation uses its stable outbox and reconciliation
workflow. Approved cancellations remain actionable on and after the scheduled
day, including retries after midnight. Ordinary current/past-day publication and
completed/locked history remain protected. A skipped workout is
never reported as canceled in Intervals.icu until its receipt says CANCELLED.

The details dialog uses labeled metric chips and numbered step cards. Repeat
groups are visually distinct without expanding their repetitions into extra
nodes. Calendar cards use colored left borders and accessible status descriptions;
status badges appear only in the details dialog. Locked sessions expose no edit
actions and do not repeat a Locked label. The moved-from date belongs to the
compact date group. The header close control is the only close button; footer
actions use full-size labels and a minimum 44px target.

## Planning timezone persistence (RUN-85)

New manual planning requests carry a runtime-validated browser timezone. Draft
creation resolves an explicit profile preference first, then the browser, then
UTC, and stores that choice in the draft constraints. Today, detail-window defaults,
prompts and JSON exports use that stored timezone. Reopening a draft, refreshing an
approved plan or changing a display preference does not rewrite its saved zone,
scheduled local dates or immutable revision history. No schema migration or
profile backfill is needed.

## Activity link migration and deployment

`20261115140000_run31_calendar_activity_link` adds nullable
`PlannedWorkout.completedActivityId`, an owner-compatible composite foreign
key to Activity, and a unique index allowing an activity to link to only one
workout for its owner. A check requires completion and lock timestamps whenever
a link exists. Existing monotonic lock triggers therefore also protect linked
workouts during refresh. The deferred foreign key permits account deletion
cascades while rejecting cross-owner links. Existing rows remain null; no
backfill or personal-data deletion occurs in this migration. [Activity matching
(RUN-42)](activity-matching.md) adds explicit link management and pinned comparisons
on top of this persistence and calendar rendering.

Apply the additive migration before deploying the new application and generate
Prisma Client. Follow the existing target assertions and runtime grants in
[database operations](database-operations.md). Production retains the standard
backup/PITR assumptions. The column, check, FK and index take ordinary DDL locks;
allow for contention when deploying against a large Activity/workout dataset.
Rollback the application first and retain the additive column and links.

The migration was applied to the marked local Docker development database and
the full migration chain was also applied to a fresh temporary local database.
The temporary database was marked NON_PRODUCTION, its target assertion and new
constraints were verified, and only that temporary database was removed.
The existing Windows engine DLL lock required generating Prisma in a temporary
project output and installing the generated code/types while retaining the
identical pinned engine. No generator configuration change is committed.

## Verification

- Unit tests cover Monday/year/month boundaries, leap dates, both DST changes,
  date-line timezone differences, unsupported year/range bounds and invalid
  date/timezone/owner payloads.
- PostgreSQL integration tests cover independent same-day moves, stale and
  concurrent edits, locks/completion through refresh, older snapshot equality,
  another owner including ADMIN, nested resource mismatches, provider disconnect,
  DST activity dates and SQL link constraints. Regressions cover custom session
  zones through refresh and linked activities performed on another day/week.
  Repeated replacement refreshes exceeding 200 retained memberships are followed
  by a move that preserves every unrelated membership, older snapshot and lock.
  Fixtures are synthetic.
- Page/action tests cover session-derived ownership, unauthenticated and
  unavailable accounts, safe read failures and invalid navigation queries.
- UI tests cover status labels, linked activities, week/month navigation,
  no-plan, sparse, loading, pending, failed and conflict/reload states.
- Feature stories expose these states. Headless Chrome checks exercised week,
  month, no-plan and loading views at 1440, 375, 320 and 640 CSS pixels (the last
  with a 2x device scale for zoom-equivalent reflow), with no horizontal
  overflow. The mobile dialog fits the viewport and closes with Escape.
  Native modal focus behavior, readable status words and semantic dark-theme
  tokens are preserved. No authenticated browser end-to-end test was run;
  database services and client interactions were verified separately.
- RUN-84 adds 30 headless Chrome story checks across 1440, 1100, 768, 375 and
  320 CSS pixels, plus 200% CSS zoom at 1440px. These cover the main calendar,
  saved/proposed schedules and five sessions on one day, with equal row heights,
  no horizontal overflow, working Week/Month selection and dialog focus restored
  after Escape. Component tests cover Arrow/Home/End selection, Today and
  week/month navigation across the year boundary, quiet empty days and read-only
  history outside the detail window.

Run `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`,
`pnpm test:db`, `pnpm build` and `pnpm build-storybook`. Database test files run
sequentially because parallel suites can conflict through PostgreSQL serializable
predicate locks; concurrency cases within each suite still run competing calls.
