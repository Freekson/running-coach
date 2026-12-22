# General running fitness plans

A plan can either use a specific owner-selected goal or improve general running
fitness without a Goal record. Its purpose is fixed when created. Existing plans,
drafts and assessments remain goal-based; no synthetic goals are created.

General-fitness plans have no automatic completion condition. They remain active
until canceled, while their detailed workout windows remain bounded and can be
updated through the existing explicit approval flow. The one-active-plan rule,
assessment requirements, remote cancellation and preservation of completed
workouts apply to both purposes.

## Implementation

- The plan purpose and optional goal are stored in the plan creation flow and carried
  through the setup, draft, approval, refresh and immutable revision snapshots.
  Require a goal exactly for goal-based plans and reject purpose changes.
- Earlier composite foreign keys include `goal_id`. PostgreSQL normally skips a
  composite foreign key check when any component is null: merely making `goal_id`
  nullable would therefore bypass owner and parent checks. Owner-and-resource keys
  remain mandatory for both purposes. Triggers check that the purpose and goal
  agree across parents and children, and that a plan's purpose cannot change.
- Identify assessments by their owned setup or draft rather than a Goal ID. Preserve
  the 20-minute prescription and require a selected assessment to be recorded.
- The version 3 AI exchange format carries `RUNNING_FITNESS` and a null goal.
  Existing version 1 and 2 requests and approved snapshots remain readable;
  an approved snapshot is never changed to upgrade it.
- Apply the same training-load safeguards and explicit human approval to both
  purposes. Goal-achievement and goal-feasibility rules apply only where a real
  goal exists; general fitness still needs evidence-based conservative planning.
- Use the existing plan cards, inputs, layout and semantic design tokens. Do not
  expose a type switch on existing plans or create a Goal as a workaround.

## Migration and verification

`20261221140000_general_fitness_plans` adds owner-scoped parent keys and the plan
purpose, makes goal references optional and enforces purpose consistency. Existing
rows default to `GOAL` and their goals, assessments, drafts and approved snapshots
are preserved. The migration takes table locks; take a verified backup and apply it with the direct migration
role before deploying the matching application.

Old application versions cannot safely process plans without a goal. Drain old
application instances before allowing creation of general-fitness plans. Rolling
back application code alone after fitness plans exist is unsafe; restore a backup
or prepare a reviewed reverse migration. Validate on empty and seeded isolated
databases, including ownership, explicit approval, refresh, cancellation and
preservation of completed history.
