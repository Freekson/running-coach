# Loading-state audit — RUN-95

Audit date: 2026-12-08. Scope: the root-route application after RUN-90, RUN-91,
RUN-93, RUN-98, RUN-99 and RUN-100 (all reported Done in Linear).
Reference: [RUN-95](https://linear.app/fr-running-coach/issue/RUN-95/audit-loading-states-app-wide-and-replace-plain-loading-text-with).

## Inventory

Route paths below are relative to `src/app/(auth)/(app)` unless stated otherwise.
Skeletons contain synthetic shapes only; their loaders do not read private domain
data. Protected route fallbacks retain the existing session and shell checks.

| Route or surface                                                 | Initial load / hydration                                                                                                             | Refresh or local action                                                                                                                     | Error and empty state                                                                                                                       |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`, Dashboard                                                   | Existing dashboard card/chart/list skeleton; reused during timezone reconciliation                                                   | Saved metrics remain during manual Garmin sync; compact status/icon and disabled controls                                                   | Individual data failures offer retry; no-activity and no-workout states remain separate                                                     |
| Dashboard assessment refinement                                  | Assessment card skeleton in its Suspense boundary                                                                                    | Assessment changes still require explicit actions                                                                                           | Read failures now offer retry; no available proposals render no card                                                                        |
| `/training`                                                      | Existing activity filters and table skeleton                                                                                         | Filter/page transitions reserve table height and use the existing row skeleton; sync preserves saved records                                | Existing validated filter errors and zero-activity result                                                                                   |
| `/training/[id]`                                                 | Summary, metrics, tabs and chart-card skeleton                                                                                       | On-demand FIT reads use chart skeletons; refresh preserves loaded charts; duplicate requests stay deduplicated                              | Existing FIT/network/auth/cooldown errors with retry, missing-data and disconnected states; FIT request timeout is 90 seconds               |
| Activity route map                                               | Shared chart skeleton inside the reserved map frame; map controls inert until ready                                                  | Retry creates a new map; usable maps survive later tile failures                                                                            | 30-second initialization timeout and map errors show Retry map; missing coordinates/configuration remain distinct                           |
| `/training/[id]/match`                                           | Saved-activity panel, date field and candidate-list skeleton, including timezone hydration                                           | Existing content remains during search/link/unlink; pending buttons disabled                                                                | Existing no-match, ambiguous-match, authorization and recoverable action errors                                                             |
| `/calendar`                                                      | Existing responsive week/month grid skeleton                                                                                         | Move/skip operations preserve the schedule and disable pending controls                                                                     | Existing unscheduled/empty dates, conflict feedback and retry behavior                                                                      |
| `/plans` Active / Drafts / Past                                  | Shared card shapes plus tab placeholder                                                                                              | Existing lifecycle dialogs and cleanup buttons retain compact progress and duplicate protection                                             | Existing unavailable, zero-active, zero-drafts and zero-past states; failed cleanup remains retryable                                       |
| `/training/plan/new` Step 1                                      | Existing setup skeleton for route and browser-draft hydration; shared form skeleton while opening setup                              | Preserve entered constraints while saving/exporting                                                                                         | Existing draft-storage recovery, unavailable draft, feasibility errors and missing-goal state                                               |
| Wizard Step 2                                                    | Form skeleton while opening export setup; existing response/file controls remain available outside pending operations                | Local file/validation requests disable repeat actions; preview skeleton includes summary, phases and calendar while checking a new response | Existing file-size/JSON/schema/semantic/feasibility feedback; retry keeps entered response                                                  |
| Wizard Step 3                                                    | Review appears only after validation; shared preview skeleton covers its pending preparation                                         | Existing approved/saved content stays visible during save, approve and separate publication                                                 | Existing recoverable save/approval/publication errors; no automatic publication or mutation retries                                         |
| `/training/plan/refresh`                                         | Reuses the wizard route skeleton for the shared update flow                                                                          | Selected plan loads the same wizard; old history remains immutable                                                                          | Existing unavailable selection, zero-approved-plans and resume recovery                                                                     |
| `/training/plan/[id]`                                            | Version selector, summary, phases and saved-calendar skeleton                                                                        | Version changes keep the displayed revision while the transition is pending                                                                 | Existing inaccessible/missing revision recovery, read-only past plans and publication errors                                                |
| Assessment results / matched activity / feedback / refinement    | Covered by plan-history loading and dashboard assessment boundary; data is server-read rather than independently fetched in the card | Existing feedback and Keep current plan buttons use compact pending controls                                                                | Existing unmatched/missing metrics, limited-evidence and action failure states; synthetic assessment regression suite retained              |
| `/goals`, `/goals/new`, `/goals/[id]/edit`                       | Existing goal-card skeleton, reused during timezone reconciliation; editor routes share the Goals layout                             | Existing goal list stays mounted through save/archive/delete; dialogs disable pending submissions                                           | Existing empty lists, goal feasibility feedback and action errors; adaptive horizon/event-date fields included                              |
| `/goals/[id]/export` and export/import compositions              | Legacy export route authorizes then redirects to the wizard; setup read now has form shapes                                          | Shared button progress for copy/download/validate; existing data remains during export                                                      | Existing export consent, validation and browser-file/clipboard failures; no credentials in shapes/stories                                   |
| `/health`                                                        | Existing page skeleton; shared chart/panel skeleton during browser-timezone hydration                                                | Health sync preserves saved history; weight-period changes preserve the plot with compact progress                                          | Weight read timeout/rejection offers Retry; successful zero-result period shows an actual empty chart; no-readings state remains separate   |
| `/settings` profile / preferences / units / provider connections | New route skeleton mirrors stacked settings cards and fields                                                                         | Existing profile, credential verification, connect/disconnect and pace controls use pending buttons; date hydration uses inline shapes      | Existing field, provider, conflict and retry errors; no provider request is initiated by a skeleton                                         |
| Garmin sync/import/resume/retry                                  | Settings route fallback covers initial saved checkpoints                                                                             | Keep existing saved progress and truthful status; existing compact progress icons retained; reduced motion disables import icon rotation    | Existing durable checkpoints, cooldown/pause, partial, disconnected and per-stream failures retained; no new background sync                |
| Account export/delete                                            | Covered by Settings route fallback; export remains a native browser download                                                         | Existing deletion confirmation and disabled pending action; archive download keeps browser download behavior                                | Existing conflict/network feedback instructs checking outcome before retrying deletion                                                      |
| `/admin` invitations / users                                     | New protected table/form skeleton; non-admins still receive not found                                                                | Independent table reads keep saved rows, disable stale row actions and show compact progress; empty pending tables use row shapes           | 30-second read timeout/rejection clears busy state and offers Retry; actual empty results use the existing empty messages                   |
| `/sign-in`, `/sign-up` (outside `(app)`)                         | Form-shaped route skeletons; invitation checking uses the sign-up form skeleton                                                      | Existing auth submit controls; sign-out now has compact progress, immediate duplicate protection and rejection recovery                     | Invitation check timeout enters the existing retry state; existing invalid/processing/expired/inaccessible and registration errors retained |
| `/app/*`, `/dashboard`, `/workouts/*` aliases                    | Existing proxy redirects to canonical destinations without a new data view                                                           | Destination supplies its loading boundary                                                                                                   | Existing redirect/auth tests retained; no separate legacy loading screen                                                                    |
| Shell reminders, toast redirect consumer                         | Optional compact notices retain their existing empty Suspense fallback                                                               | No large content block or provider fetch is represented by these boundaries                                                                 | Existing reminder/notice error handling retained                                                                                            |

## Shared behavior

`src/components/ui/Skeleton` supplies decorative line/title/value/control/chart
shapes, inline date placeholders, labeled busy regions, field groups and a
30-second slow-load recovery control. Existing dashboard, health, goals and wizard
page skeletons also expose that recovery control. It offers an explicit reload;
it does not assume a stalled request failed or retry any write automatically.

`LoadingState` is reserved for compact progress. Its large variant now renders
field skeletons. Compact progress uses the same CSS spinner as `Button`.
Reduced-motion users receive static shapes and static progress icons. Skeleton
content is hidden from assistive technology and contains no controls; the loading
announcement is visually hidden. Loading announcements and recovery controls sit
outside the busy content subtree so live updates are not deferred by `aria-busy`.
The dashboard, goals, health, wizard, calendar and activity fallbacks use the same
structure. Delayed recovery text updates a live region present from initial render.
Nested calendar shapes omit recovery controls so decorative content stays inert. Covered
Admin row actions remain disabled after read failures until a successful retry.
Inline timestamps wait for the existing athlete-local timezone resolution.

Client read timeouts apply to invitation checking, Admin lists, weight charts,
FIT reads and map initialization. Route requests and server-action mutations keep
their existing platform/service deadlines and outcome semantics. No mutation is
canceled and retried speculatively. Browser loading recovery is available after
hydration; a JavaScript-disabled or stalled pre-hydration request still relies on
the framework/platform response deadline.

## Verification and handoff

- Shared DOM tests cover busy announcements, decorative tab order and slow-load
  keyboard recovery. A compact layout snapshot distinguishes form, table,
  summary, chart and calendar compositions during server rendering.
- Delayed Admin reads retain rows, then settle into a genuine empty state.
  Timeout tests verify busy cleanup and explicit retry. Weight tests cover
  retained charts, failed reads, retry and an empty chart period. FIT/map and
  sign-out tests cover duplicate protection and recovery.
- `App/Loading states` Storybook stories cover the audited page compositions,
  including wizard setup/review, assessment, invitation and both calendar views.
  Use these for visual inspection without sessions, credentials or athlete data.
- Real-browser visual checks use local Storybook at 1440px, 375px and 320px,
  plus 200% CSS zoom. They inspect overflow, visible bare placeholders,
  interactive skeleton controls and reduced-motion animation. This is not an
  authenticated end-to-end test or a hardware screen-reader speech test.
- No schema changes, migration steps, API contract changes or provider behavior
  changes are required. Existing authorization, manual sync, export and separate
  publication regression tests are retained. Database-dependent integration
  checks remain dependent on an explicitly configured test database.

Suggested PR title: `RUN-95: Add layout-matched loading states across the app`.

Suggested PR description: Replace bare loading placeholders and large spinners
with shared skeletons across route, hydration, wizard and chart states. Preserve
saved data on Admin and weight-chart refreshes, add explicit recovery for stalled
reads, and document the route audit and synthetic visual/test coverage. No schema
or API changes.

### Recorded checks

- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` and
  `pnpm build-storybook`: passed. Storybook retains its existing bundle-size and
  client-directive warnings.
- `pnpm test --exclude '.tmp/**' --maxWorkers=4`: 2,194 passed, 341 skipped across 209 passing
  files and 31 skipped files. The skipped integration checks need their configured
  test services/database. Plain `pnpm test` also collected the pre-existing,
  Git-ignored `.tmp/run100-route-fixed.test.ts`, whose relative `./current-user`
  import cannot resolve. That scratch file was left untouched.
  The default worker run also hit the Prisma configuration test's five-second
  import timeout; its isolated rerun passed, as did the full run with four workers.
- Local headless Chrome checks include 16 loading stories at four viewport/zoom
  combinations (64 cases), with reduced motion enabled. Representative screenshots
  were inspected, including mobile activity metrics and zoomed plan history.
  Temporary evidence is under `.tmp/run95-visual/`; these artifacts contain only
  synthetic shapes and are not committed.
- Not verified: authenticated deployment/device flows, database-backed integration
  tests without test configuration, native browser zoom, and screen-reader speech.
  Zoom checks use 200% CSS zoom; keyboard and accessibility semantics have DOM
  coverage. The Linear issue remains In Progress pending any required manual
  acceptance.
