# Initial Assessment and manual plan calibration (RUN-98)

An assessment is an optional first workout inside the existing plan wizard. The
saved goal, full macro strategy, manual ChatGPT exchange, immutable revisions and
separate Intervals.icu publication remain the same workflow. There is no scheduled
sync, automatic proposal, approval or publication.

The pre-plan assessment belongs to a `PlanSetup`, which owns the selected goal and
is associated with the draft once it is opened. The assessment is identified by
its own ID at `/training/assessment/<assessment-id>`; legacy goal URLs redirect to
the latest owned assessment. Approval uses the assessment from that specific draft,
not an earlier plan merely sharing the same goal. All lookups remain owner-scoped.

## Selection and product policy

RUN-97 feasibility gates run before assessment selection and again at import and
approval. Missing Garmin records mean unknown current evidence, not a novice.
A recorded activity within the last 14 local calendar days avoids a new assessment,
regardless of its sport or which plan an earlier assessment belonged to. When there
is no recorded activity in that period, the app requests the assessment. Missing
records are not proof of inactivity; the 14-day window is a product choice, not a
clinical cutoff or a validated fitness score. Limited running history can still
lower confidence and other goal feasibility checks continue to apply.

Once started, the assessment must be completed and its activity recorded before
creating a plan; a later skip request cannot change it. Another pending assessment
prevents issuing a duplicate. Earlier saved skips remain valid. Adequate history
cannot be overridden by sending an assessment flag directly to the server.

`initial-assessment-v1` issues a controlled run-walk at conversational effort on
the first available training day. Its total time is the smaller of 20 minutes and
the chosen session cap, with warm-up/cool-down walks and short jog/walk repeats.
The cap, timing proportions and data-quality thresholds are conservative product
choices, not a prescribed medical protocol. The response must retain the exact
issued workout ID, date and canonical definition as the first session. No numeric
pace/HR zones, maximum-effort trial or physiological fitness estimate is issued.

The current pre-plan assessment is a 20-minute easy session, with walking or
stopping allowed whenever needed. It does not offer duration or ability controls.
A linked draft with a shorter session limit must be updated to at least 20 minutes
before starting it; the app does not silently shorten the workout. Existing
assessment definitions and completed history are retained.

The approach follows the general principles of comfortable, gradual run-walk
activity, walking warm-up/cool-down and stopping when something feels wrong in
the [NHS beginner running guidance](https://www.nhs.uk/better-health/get-active/get-running-with-couch-to-5k/couch-to-5k-running-plan/).
Conversational effort uses relative intensity rather than a universal speed;
see the [CDC talk-test guidance](https://www.cdc.gov/physical-activity-basics/measuring/index.html).
Neither source validates this app's assessment duration, readiness thresholds or
low/moderate confidence labels. One easy session cannot establish VO2max,
thresholds, reliable race predictions or exact personal zones.

## Results, feedback and privacy

The athlete explicitly publishes, completes the session, syncs Garmin activities
on the assessment page, and chooses the matching stored Activity. Sync only runs
the activities stream and refreshes the list after saved work, including partial
results; it does not automatically select or record a run. A disconnected Garmin
account is linked to Settings. If an initial activity import is required, the sync
button shows a toast and opens the import section of Settings. Only owned RUNNING Garmin records from the
current verified Garmin account can support refinement, including retained records
after disconnect. A manual completion marker alone is not evidence.

Results use recorded timer duration, otherwise recorded elapsed duration, paired
duration/distance pace or labeled recorded speed. Missing duration, distance, HR
or splits remain unavailable. Contradictory times, implausible paired speed and
less than half the prescribed duration lower objective reliability. No observed
field is filled from the prescription. Missing HR alone does not invalidate a run.
At most 20 stored splits are displayed/exported.

Optional nullable effort, discomfort and early-stop answers are stored in
`workout_feedback`, scoped by owner, logical workout and matched Activity. There is
no free-text medical history field. Athletes can remove feedback. Replacing a
match never transfers old feedback onto another Activity. Terminal or historical
versions expose results read-only and disallow mutation. Account archives include
the owner's answers; deleting an Activity/workout/account cascades its feedback.

New AI requests include available saved workout effort, discomfort and early-stop
feedback as part of the core training context. Issued requests remain immutable;
legacy requests that excluded feedback retain their original content and are
reissued before reuse in the current wizard. Existing activity-metric, HR and lap
choices still apply independently. Feedback also constrains server approval safety
checks. No diagnosis is inferred. Concerning reported symptoms receive cautious
copy; incomplete sensor data alone is not presented as a medical concern.

## Refinement and idempotency

`plan-calibration-v1` offers the first reliable matched assessment for a
low-confidence review. Keep current plan records an acknowledgement without
changing or publishing the plan. Two additional usable, explicitly matched
sessions after acknowledgement/revision allow follow-up review; a skipped
assessment waits for three sessions. Reported early stops do not count as new
usable sessions. Hard effort, discomfort, incomplete evidence or fewer than
three reliable observations keep approval conservative.

Evidence hashes use policy, stage and sorted logical Activity IDs. Reimports,
timestamp/timezone edits, late FIT enrichment and optional feedback edits do not
become additional workouts. Flagged connected duplicate groups count once. The
bounded set retains the assessment plus up to 199 most recent matched sessions;
acknowledgements/provenance retain up to 200 IDs. Export includes the assessment
and up to 19 other recent observations. These are context limits, not deletion
of stored activity history.

Update plan exports fresh stored context through the existing manual exchange.
Review shows the existing before/proposed diff and explains confidence. Sparse
evidence or concerning feedback cannot introduce new exact intensity targets,
increase the longest approved session or exceed approved peak weekly workload.
Preserved sessions in the same week count toward that check. Existing constraints,
feasibility, completed/locked history and stale-request safeguards also apply at
preview and approval. A no-change revision is valid. Approval records server-owned
evidence provenance even when AI metrics are withheld, so saving a version does
not prompt again for the same run. Only a later explicit publication sends any
approved future changes to Intervals.icu. Watch delivery remains unverified until
the established physical-device check.

## Migration and operations

Migration `20261207090000_run98_assessment_feedback` only adds
`workout_feedback` and `plan_refinement_states`, owner-compatible composite foreign
keys, bounded acknowledgement arrays and validation checks. It does not alter
approved revisions, provider state or completed history, and needs no backfill.
Existing v1 requests/snapshots remain valid because new fields are optional.

Deploy the additive migration, then runtime grants, then application code using
the guarded release sequence in [Database operations](database-operations.md).
The new tables need mutable runtime DML; existing immutable revision grants stay
unchanged. No RLS protection is assumed. Migration locks affect the newly created
tables and brief FK validation against parent keys; there is no bulk data rewrite.
Rollback application code first and retain the additive tables and private data;
dropping them would lose feedback/acknowledgements and requires a separate reviewed
change. Normal backup/restore and account deletion cover both tables.

Tests live beside `src/server/plans/assessment/`, the assessment UI and existing
feasibility/export tests. `pnpm test:db` includes the synthetic two-user workflow;
`pnpm db:test:recovery` applies all migrations on disposable PostgreSQL and verifies
restore. Provider/device behavior is not proven by those local checks.
