# Goal feasibility (RUN-97)

RUN-100 supersedes the deadline and fixed macro-end assumptions below. See [deadline-free Goals, adaptive contracts and migration](adaptive-goals-and-plan-horizons.md) for current behavior; dated v1 examples remain historical compatibility references.

`src/lib/goal-feasibility.ts` is the shared deterministic evaluator for the goal
form and server enforcement. Its versioned outcome is `allowed`, `caution`,
`blocked` or `insufficient_evidence`, with reasons, evidence confidence, required
pace, progression guidance and optional alternatives. These are product safety
guardrails, not a personalized medical assessment or a promise of race readiness.

## Background and evidence

`AthleteProfile.runningBackground` stores an explicit self-report: new runner,
returning runner, currently training or unknown. The nullable field deliberately
has no backfill from the legacy `experienceLevel = BEGINNER` default. Lack of
Garmin history does not establish novice status. Authenticated goal saves and
Step 1 saves can store an explicit selection without changing other preferences.
For old browser drafts, export accepts separate background metadata even when
the user excludes that background from AI sharing. A novice report can tighten
the safety assessment; incoming export JSON cannot replace a stored novice
report with a claim of experience. A successful novice export persists that
explicit report so later import and approval can recheck it independently.
The latest explicit athlete report from an immutable legacy issued request can
supply a missing background; newer privacy-redacted requests do not revoke it.
This fallback stays owner/goal scoped, while a current explicitly saved profile
takes priority. An explicit novice report in legacy export input is also persisted
independently of AI consent, just like the separate background metadata.
Reissuing a request also retains a known legacy novice report in the profile, so
later export-only metadata cannot erase it; an explicit profile/background save
can still change the athlete's reported background.
LLM response prose and client-supplied feasibility outcomes are never authoritative.

The owner-scoped service reuses the existing recorded-history reader: the bounded
84-day evidence window and 20 representative run / 40 lap limits. Current capacity
uses the last four completed weeks, valid paired distance/time observations,
recorded pace and HR from the same run (or a recorded kilometre lap), weekly
totals where coverage establishes them, longest relevant effort and load trend.
Missing/inconsistent values remain unknown. A short fast lap is not a race result.
The service never initiates Garmin Sync or calls a provider.

## Rules and conservative alternatives

- Scheduling permits at most one run per day: 1–7 weekly runs. Month/year capacity
  uses the actual local calendar, including leap years. Requested consistency
  must fit the selected weekly sessions and available weekdays.
- Pace is computed in canonical metres/seconds. Above 15 m/s (54 km/h) is a
  deliberately generous running-unit sanity bound, not an estimate of the
  athlete's performance ceiling. Performance goals additionally use the
  distance-aware benchmark boundary below, even for experienced/unknown athletes
  and undated targets. Supported but demanding progression receives a caution.
- A past deadline requires revision. No deadline is invented for an undated goal.
  The short 14–28 day detail window never determines the full goal horizon.
- Only an explicitly reported new runner without comparable recent capacity is
  subject to preparation floors: 63 days for distances of at least 10 km, 112 days
  for at least 20 km and 182 days for at least 40 km. These staged product rules
  do not apply as universal minimum dates for experienced runners. Three recent
  valid runs and a relevant longest effort (at least 80% of the target, capped at
  30 km) prevent blindly applying the novice timetable to contradictory records.
- A new runner's dated target within 63 days is blocked for over 30 km/week of
  volume (unless recorded capacity already supports it), or for a sub-4 min/km
  performance over at least 3 km without comparable evidence. Minor frequency
  cautions do not require acknowledgements.
- Clear proposed-workout extremes are also rejected at import and direct
  approval for a reported novice without a recorded 10 km effort: more than
  10 km of known running in a session or 30 km in a calendar week. These generous
  upper limits are **not** recommended starter loads. Estimates use known lower
  bounds, never equate unknown distance with no training, and ignore cancelled
  or historical sessions. One assessment does not remove these limits; at least
  three relevant observations plus a recorded 10 km effort are required before
  the starter-specific upper limits cease to apply. Existing workload checks
  still apply. An excessive proposed workload gets a repair prompt using the
  same issued request; it does not unnecessarily require changing a valid goal.
  Only RUNNING sessions contribute to these distance limits. Import preview and
  approval both check the complete merged schedule, including sessions outside
  the detail window that share a calendar week with proposed workouts.
- Suggestions are optional: build toward 5 km in 63 days, choose the documented
  later date, or align frequency with the schedule. Clicking changes form inputs;
  only Save changes a goal. Custom titles and previously approved snapshots are
  not silently rewritten.

The starter suggestion follows the gradual structure of the
[NHS Couch to 5K programme](https://www.nhs.uk/better-health/get-active/get-running-with-couch-to-5k/couch-to-5k-running-plan/),
which uses nine weeks and three run–walk sessions per week. Longer novice staging
is a conservative product policy informed by
[Houston Methodist's preparation guidance](https://www.houstonmethodist.org/blog/articles/2019/dec/how-to-avoid-undertraining-for-a-marathon/)
(four months for a half marathon, six for a marathon) and
[HSS's discussion of beginner marathon preparation](https://news.hss.edu/want-to-run-a-fall-marathon-its-time-to-pick-a-training-plan-for-your-goals/).
These sources do not establish a guaranteed individual minimum or a rigid weekly
percentage-increase rule. Review the versioned policy if new evidence warrants it.

### Distance-aware performance boundary

The global peak-speed check alone allowed a 10-minute 5 km (30 km/h), confusing
sprint speed with sustainable race performance. Performance goals now reject
times below a shared distance-dependent benchmark curve. This applies before
background/history rules, so self-reporting experience, missing records or
choosing a distant date cannot bypass it. Existing saved goals are not rewritten.

The static benchmark table was reviewed on 2026-12-05 against
[World Athletics' published 5000 m results](https://assets.aws.worldathletics.org/document/6a2d78484267c2c65aff5487.pdf)
and the [IOC running-record table](https://www.olympics.com/ioc/news/athletics-all-track-and-field-world-records-at-a-glance).
It uses the fastest published men's marks across track/road, including published
marks pending ratification, without sex, age or surface restrictions. The 5000 m
reference is 755.36 seconds (12:35.36). Intermediate distances interpolate time
linearly in log-distance/log-time space. The supported lower bound allows times
1% faster than the curve to accommodate rounding and small record improvements;
it is a product validation policy, not a scientific proof of human limits or a
personal fitness prediction. At 5 km, integer-second targets below 12:28 fail;
13:00 and 15:00 remain supported. Below 60 m only the peak-speed check applies;
above 100 km the boundary retains the 100 km reference pace without extrapolating
further fatigue. Compare unrounded canonical metres/seconds, not displayed pace.

Review and update these benchmarks when new published performances exceed the
allowance. Validation has no live third-party dependency and performs no provider
calls. The same pure evaluator serves client previews and every server plan gate.

## Enforcement and privacy

Creation/editing checks the proposed goal inside the goal transaction. Wizard
entry, direct draft creation, constraint/background saves, ChatGPT request
issuance, response import, direct generated-plan validation, final approval and
refresh creation re-read current owner data. Approval never trusts an LLM's
assessment, warning text or an old snapshot alone. New reads do not mutate
approved historical goal/plan revisions. Blocked legacy targets require an
explicit goal edit or staged starter goal before the next new plan/update.

Preview context is minimized, owned data delivered through the authenticated
page. Server mutation checks remain authoritative if browser context is stale or
unavailable. Safety checks can read withheld history internally; exported JSON
still respects consent. When core/background sharing is excluded, the request
gets generic conservative guidance rather than private evidence or explanations.
No credentials, GPS tracks or private activity titles are added to this contract.
`trainingContext.goalFeasibility` is an optional additive v1 request field;
responses retain their existing schema and always need explicit local approval.
No publication or sync is triggered by feasibility checks.

### RUN-98 integration

`assessmentRecommendation` offers an optional, short controlled easy run/run–walk
when there is no recorded activity in the last 14 local calendar days. A recent
activity of any sport avoids another assessment, while sparse running evidence
still lowers confidence. Blocked targets instead
return `revise_goal_first`: one short result cannot waive a deadline restriction
or justify a sharp workload increase. The assessment is not an all-out test or
proof of VO2max, thresholds or exact personal pace/HR zones. Every later plan
revision re-reads current observations before applying the same feasibility gates.
The assessment workout lifecycle, results/feedback UI and adaptive refinement are
owned by RUN-98; RUN-97 provides the shared recommendation and safety boundary.

## Migration and recovery

`20261205120000_run97_running_background` adds a nullable VARCHAR column and a
CHECK constraint on the existing owner-keyed profile table. Apply the migration
before deploying code that selects the column. No rows, existing values, grants
or ownership relations are rewritten. PostgreSQL takes a brief table lock for
the ALTER statements; use the usual guarded migration deployment.
Older application code can coexist with the nullable column. To recover an
application deployment, roll back code and leave the additive column in place;
do not drop self-reported data as part of an application rollback.
