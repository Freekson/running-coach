# Plan response validation and repair (RUN-36)

RUN-100 supersedes the deadline and fixed macro-end assumptions below. See [deadline-free Goals, adaptive contracts and migration](adaptive-goals-and-plan-horizons.md) for current behavior; dated v1 examples remain historical compatibility references.

`src/server/plans/exchange/import.ts` exposes `previewPlanImport(owner, command,
jsonText)`. The command selects `goalId`, `draftId` and the issued `requestId`;
ownership comes exclusively from a verified server session. The server action at
`src/app/(auth)/(app)/goals/[id]/import/actions.ts` authenticates and delegates.
RUN-37 owns the wizard UI and subsequent explicit approval/persistence flow;
RUN-38 owns refresh diff presentation. Neither is added by this issue.

## Validation boundary

The service reads the immutable issued request, latest issuance sequence,
current owner-scoped Goal/Draft, plan pointer, revision and workout locks in one
serializable transaction. A foreign or unknown request has the same result,
including for ADMIN. Changed goals, constraints, draft versions, superseded
requests and approved revisions require a new export. New logical workout IDs
cannot collide with existing IDs in any plan. Live completion, lock and local-date
checks supplement the original request-relative contract checks. The detail
window must still be entirely future at import time. Completion timestamps are
compared for every commitment in the issued snapshot, including sessions omitted
from the response. A completion change requires a fresh export before any
workload preview or prior warning acknowledgements can be accepted.

`validation.ts` provides the same provider-neutral `validatePlanResponse`
pipeline for manual responses and a future generation adapter. It reuses RUN-34
Zod contracts and RUN-28 canonical WorkoutDefinition semantics. There is no
alternative provider-specific validation or threshold configuration. The shared
validator defaults to the export date for reproducible warning identifiers;
the authenticated service supplies today's athlete-local date when importing.

- Incoming text is capped at 128 KiB UTF-8 before parsing. Arbitrary JSON nesting
  is limited to 32 levels, counting outside escaped strings. Canonical workout
  repeat depth/count/group bounds still apply independently.
- Repeat expansion is counted algebraically: at most 10,000 expanded steps per
  created/updated workout and 100,000 across definitions submitted in the response.
  Unchanged approved definitions, including locked commitments, are preserved
  without applying new import caps retroactively. They still contribute to
  workload estimates; canonical structure and input byte/depth bounds still apply.
  Loops are never expanded in memory.
- Dates, weekdays, full macro horizon, contiguous phases, request identity,
  version, detail window and calendar-week capacity use the issued contract.
  Duration limits additionally include pace-based estimates. A measurable
  contradiction blocks; an unbounded manual-lap/distance duration produces an
  explicit review warning instead of an invented pace. Unchanged protected
  commitments retain the existing contract's duration-preference exception.
- Explicit create/update/cancel operations preserve omitted commitments.
  Validation against RUN-33's replacement merge supplies original retained
  definitions explicitly, including protected history. Privacy-filtered export
  labels never overwrite approved source text.

The result is either blocking `errors` with typed `(string | number)[]` JSON paths
and `expected` values, or a valid preview containing the parsed response, proposed
running sessions, weekly totals and reviewable warnings. Contract errors include
a minimal copy-ready repair prompt. Authorization/staleness/live-lock errors
instead ask for a fresh owner-authorized export and return no AI repair prompt.
Errors never include submitted values, unknown property names, source health/GPS
context, original JSON or infrastructure exception text. At most 40 contract
errors enter a repair prompt.

## Proposed training summary

`training-load.ts` retains `LOAD_METHOD_VERSION = recorded-load-v1` and calculates
proposed running sessions and totals for successive seven-day periods in the detail
window. Scheduling capacity still uses local Monday-Sunday calendar weeks. Repeated
step totals include only their prescribed target and do not establish intensity.
The review no longer generates warnings based on recent frequency, weekly load,
longest runs or approximate repeat spacing: recorded history can be incomplete and
these comparisons cannot establish that a plan is unsafe. The existing validation
of schedule constraints, feasibility and protected history remains in force.

When a selected session time limit cannot be checked because a workout uses
unbounded distance or lap steps, review identifies the affected sessions and the
selected limit. A measurable duration contradiction remains a blocking error.
A valid preview is not a medical or physiological safety judgement.

## Explicit review and publication

Warnings have deterministic IDs bound to the parsed request, response, evaluation
day and method. Send `acknowledgedWarningIds` and optional `warningRationale` to
recompute the preview. A changed response invalidates previous acknowledgements.
Missing acknowledgements do not make the JSON invalid; they leave
`readyForExplicitApproval: false`. Even fully acknowledged previews always return
`requiresExplicitApproval: true`, `approved: false`, `published: false`.

Preview performs **no writes**, including on valid input. Nothing calls Garmin,
Intervals.icu, OpenAI, approval services or publication outboxes. The next approval
flow must rerun live validation and warning review server-side; never trust a
client-returned preview or reuse a preview after a lock/version change. RUN-33's
explicit approval repeats identity/history checks. Publication remains a separate
user-confirmed RUN-41 action.

RUN-37's [plan creation wizard](plan-creation-wizard.md) now composes this preview
with the manual exchange UX. Its initial-plan approval reruns preview and warning
acknowledgements in the same serializable transaction as immutable revision
persistence. RUN-38's [refresh workflow](plan-refresh.md) uses the same service
with an owner-only diff from complete persisted definitions. Import alone remains
read-only. Original approved narrative is visible in that local diff, never added
to AI request/repair payloads by the preview service.

## Verification

`pnpm test` covers different recorded histories, proposed session totals,
invalid nesting/byte sizes/repeat expansion, typed repair paths, date/weekday/
duration constraints, DST and acknowledgement of an uncheckable time limit.
Mocked serializable retries recheck newly acquired locks. The guarded
`import.integration.test.ts`, included in `pnpm test:db`, exercises real PostgreSQL
ownership, superseded exports, changed draft constraints, concurrent refresh
approval, newly completed workouts and preservation of drafts/approved revisions
without publication mutations. It requires the existing isolated nonproduction
database guards. No schema migration, new environment variable or dependency is
needed.
