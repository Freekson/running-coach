# Plan creation wizard (RUN-37)

RUN-100 supersedes the deadline and fixed macro-end assumptions below. See [deadline-free Goals, adaptive contracts and migration](adaptive-goals-and-plan-horizons.md) for current behavior; dated v1 examples remain historical compatibility references.

Open **Create plan** from `/plans`. The authenticated nested route
`/training/plan/new` uses the existing app shell and session owner.

## Athlete workflow

1. **Goal & Training Schedule:** select an existing, unarchived goal or create one
   with the shared goal form. Set the training start, weekly sessions, available
   day chips and optional time limit. Choose the next 2, 3 or 4 weeks of workouts;
   the overall strategy may extend to the goal date. Existing strategy dates are
   retained in saved constraints without a separate Advanced settings section.
   Continue saves constraints.
   Once a goal is selected, the card hides Create a new goal; it remains available
   while choosing or changing the goal. Initial navigation and browser-draft
   hydration show a skeleton matching the goal, schedule and background sections.
   Schedule validation and request failures use toast notifications. A failed
   server request retains the Reload saved schedule recovery action.
   Existing goals, profile defaults and PlanDraft
   records are reused. Opening this creation route never turns an existing
   approved plan into a refresh draft.
2. **Export / Chat / Import:** follow three numbered instructions to copy the
   request, send it to ChatGPT and import `training-plan.json`. **Copy prompt**
   prepares the request and copies it in one click; **Download JSON** is an
   alternative. A compact automatic-context summary and **Preview exact shared
   data** disclose the request. The preview, copy and download actions share one
   wrapping row. **Optional health data** shows both sensitive
   recovery and saved-note opt-ins directly. There is no core-category checklist, manual
   context form or race/result/date/pace input in Step 2. Exact
   prompt/request inspection opens a dialog only on demand, including the manual
   copy fallback if clipboard access fails. Raw JSON, UUID/bytes and diagnostic
   tables do not occupy the default screen. Uploading the JSON file prepares the
   response for review; the wizard does not accept pasted response text.
   **Continue** in the shared step footer
   performs owner-scoped schema, semantic, freshness and workload validation.
   Blocking errors show their paths and recovery guidance; repairable errors
   provide a selectable, copyable repair prompt.
   **Back to Goal & Schedule** retains selections, the current request and response.
   Steps 1 and 2 share the step counter and Continue footer layout. **Save & exit**
   appears only in step 1.
   New plans may start today in the plan timezone. Updates remain future-only.
   A 14-day initial window from 6 December through 19 December is valid; it does
   not require moving the goal date. Export reports date, size, optional-field
   and stored-data validation failures separately, without exposing private values.
3. **Review & save (RUN-90):** a compact overview shows the goal, full-plan dates,
   saved weekly schedule and planned time in the first seven days. Structured
   phases keep their longer notes/strategy behind disclosure. The shared read-only
   calendar opens canonical steps on click. The review highlights workouts whose
   duration cannot be checked against a selected time limit; ChatGPT notes stay collapsed.
   One **Save training plan** click explicitly saves the immutable local revision
   and acknowledges only the warning IDs in that current review. If live server
   checks return new concerns, they are displayed and another deliberate click is
   required. No per-warning or final confirmation checkbox is used. The saved view
   links directly to the created/updated plan, with publication kept separate.
   The RUN-97 optional assessment recommendation is tied to the first actual
   imported session, without rewriting its steps or treating a recommendation as
   an observed result. Assessment completion/calibration remains owned by RUN-98.

Manual ChatGPT exchange is the MVP generation stage and needs no OpenAI API key.
The generation stage composes the existing export feature independently from the
shared import/review/approval stages. Future automatic generation can replace this
stage and converge on the same response boundary. No automatic mode, credentials,
paid fallback, Garmin sync, provider request or publication is added here.
Publishing requires a separate explicit Intervals.icu action; this wizard does not
provide a shortcut that publishes imported suggestions. The shared wizard also
supports [approved-plan refresh](plan-refresh.md) through RUN-38's separate entry point.

## Persistence and authorization

Current running background is collected once in step 1: Not specified (unknown),
New to running, Returning after a break or Currently training regularly. Unknown
stays unknown when no selection exists or a draft is restored; missing Garmin
history never supplies novice status. Existing selections are retained.
The removed first-ever control adds no inference: new answers retain
`firstWorkoutEver: null`; explicitly reported values in older drafts remain intact.
Step 2 includes this background when the athlete-report category is selected,
which is always included in the current UI. Legacy core-category exclusions are
reset on restoration and their cached exports are discarded for explicit reissue.
Optional recovery and sensitive-note choices retain their previous effective values.
Pain/fatigue notes and recovery have separate opt-in choices. The retired manual
context and race fields are not rendered, even in collapsed panels. Restoring
legacy form state discards those unsupported inputs and invalidates requests that
used them, keeping the schedule, consent choices, saved sensitive notes and response
text. New requests use persisted running evidence and supported profile preferences.

Unsaved schedule edits, optional background/consent choices, the current export,
response text and current step are saved in browser localStorage under an
account-specific versioned key. Initial drafts also retain a goal-specific browser
snapshot so changing goals does not discard recoverable work. Selecting a goal
automatically restores its saved schedule, background, export choices and response
at step 1. Current work is saved before switching, so normal restoration needs no
confirmation or separate reopen control. If browser storage cannot preserve the
current work, a confirmation lets the user cancel or switch without saving.
If a saved goal draft cannot be read, selection stops and a toast offers a retry;
the existing snapshots are not replaced. An initial read failure shows Retry
loading draft and pauses autosave until the saved work can be read.
Restored initial drafts use the latest goal name and target date from the
authenticated page. A changed target date returns to step 1 and requires a fresh
export, while keeping schedule edits, background, consent and response text.
After a server failure, Reload saved schedule remains
available to resolve changed versions without discarding background or response.
Approving removes both browser snapshots for that draft. Server constraints remain
in the existing draft.
Local input is runtime-validated on restoration; malformed response text is
preserved for repair. Restoring a review never restores trusted validation,
warning acknowledgements or approval. The athlete must explicitly revalidate.
Storage failure shows a warning toast with instructions to keep the tab open or
copy the response, and the save indicator reads Draft not saved. Browser storage
is local to this browser, not a cross-device draft sync.
Successful approval removes that local wizard entry.

File reads immediately invalidate the prior review and keep validation, navigation
and import controls pending until reading completes. Preview results are discarded
if their input generation has changed. Approval uses the exact response text and
goal/draft/request identities that produced the displayed review; this binding is
never restored from browser storage. Reselecting the current goal is a no-op and
preserves the export, response and unsaved constraints.
Returning through step 1 without edits also preserves the current export and its
response identity. Editing the schedule, detail window or privacy choices still
invalidates the export; explicitly reopening or preparing another export requires
fresh validation.

All server actions authenticate independently and derive the owner from the
verified session. `approvePlanImport` reruns the issued-request validator and
warning review inside the same serializable transaction as draft validation and
immutable approval. The creation route accepts initial responses; the refresh
route uses the same service with explicit operations. Both require `approve: true`.
Live request/draft/goal versions, dates, identity collisions and warning IDs are
rechecked. Existing revision persistence handles immutable snapshots and conflict
retries. Concurrent approvals produce one revision; replay is refused. No
publication record is created. Invalid imports, stale exports and failed
approvals preserve the draft and every previously approved revision.

There are no schema migrations, new dependencies or environment variables. Existing
RUN-33/35/36 migrations and runtime grants must already be deployed.

## Verification

The implementation includes action authentication tests, browser interaction and
restoration tests, local storage validation tests, and guarded PostgreSQL approval
tests alongside `exchange/import.integration.test.ts`. Cases cover a first-time
athlete with no goal, invalid responses and repair prompts, deliberate saves and
changed-warning retries, unsaved constraints and versions, account switching, file-size limits,
storage failure, same-draft reopening, cross-user/ADMIN access, wrong nested IDs,
superseded exports, changed constraints, replay, concurrent approval and preserved
approved history/publication counts.

On 2026-11-16, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test --maxWorkers=2`
(1,573 passed; 195 guarded DB/live tests skipped), `pnpm build` and
`pnpm build-storybook` passed. The full guarded `pnpm test:db --maxWorkers=2`
passed 188 tests; after adding the concurrent approval case, the targeted guarded
import/approval suite passed all 12 tests. No live provider or device delivery was
tested. Storybook has guided-flow, no-goals, failure and narrow-review examples.
The final focused UI/action/storage run passed 20 tests, including the added guard
that disables navigation and import while an export request is being issued.

The review follow-up adds four regressions for same-goal reselection, delayed file
reads with a changed 40-minute workout and no warnings, failed file reads, and
invalidated in-flight previews. All four failed against the reviewed code and
passed after the fixes; the focused UI/action/storage/export suite passed 24 tests.
The follow-up full suite passed 1,578 tests with 195 guarded DB/live tests skipped.
Formatting, lint, standalone typecheck, the production build and Storybook build
also passed. Database and provider behavior did not change in this client-only fix.

Headless Edge exercised the synthetic wizard through all three stages at 320px
and 375px, including 200% CSS zoom. It verified no horizontal page overflow,
the dark canvas, Manrope headings and visible 2px keyboard focus. The check found
and fixed an intrinsic grid-column overflow in the reused export preview. These
checks do not establish physical-device clipboard/download permissions or live
ChatGPT/provider interoperability.

Changed areas are the Training launch link and nested wizard route/actions,
the staged export feature and its persisted form schema/styles, transaction-aware
preview and revision approval services, the initial import approval service,
co-located stories/tests, and this workflow/validation documentation. No shared
primitive or generated contract artifact changed.
