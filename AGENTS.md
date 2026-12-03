# Running Coach — Agent Instructions

## Product and architecture

- Private invite-only multi-user running/endurance planning app: Next.js App Router, TypeScript, Prisma, Neon PostgreSQL, Vercel.
- One Next.js app for MVP. Do not add NestJS, Redis, Kafka, or a queue system without an architecture decision.
- Source of truth: Linear issue acceptance criteria + relevant docs in `docs/`. Do not read every doc for an unrelated small change.
- Follow [Engineering Workflow & Code Quality](https://linear.app/fr-running-coach/project/running-coach-2730d3d0f69a) for issue and PR evidence.
- Business logic and external provider adapters belong in `src/server/<domain>/`; route handlers and server actions authenticate, authorize, and delegate to services. UI components/hooks must not import server modules.
- Group cohesive server concerns under their domain (for example, `src/server/auth/invitation/`) with tests beside implementation. Keep imports explicit and server-only boundaries intact; avoid barrels that create cycles or pull server modules into client code.

## Non-negotiable invariants

- Personal data is always owner-scoped. Derive `userId` from a verified session on the server; never from untrusted client input. Check nested resource ownership. Tests must exercise a _different user_.
- Only ADMIN can create/list/resend/revoke invitations. Invitees start as USER. ADMIN cannot implicitly read another user's health data.
- Third-party credentials and encryption keys never reach browser bundles, logs, AI JSON exports or fixture files.
- Workout definitions are canonical, versioned, validated at runtime. Adapters handle Garmin/Intervals.icu mapping.
- A saved, approved training plan revision is immutable. Refresh may alter only approved future workouts; never rewrite completed history.
- External API effects need stable IDs, retry protections and truthful sync statuses. Published to Intervals.icu != verified on Garmin watch.
- Treat all imported JSON and third-party payloads as untrusted. Only explicit human approval can publish an AI-created training plan.

## Code conventions

- TypeScript strict mode. Prefer narrow types and Zod validation at untrusted boundaries; don't add broad `any`, casts or blanket lint disables to make checks pass.
- Keep changes issue-scoped and simple; use existing libraries and architecture before creating new abstractions.
- Source formatting: Prettier. Correctness linting: ESLint. Type correctness: `tsc --noEmit`.
- Add unit/contract tests for domain changes, integration tests for auth, sync and DB changes, and include negative-path / ownership cases.
- For UI changes, use the semantic color and typography tokens and reusable styles in `src/app/globals.css`; follow `docs/design-tokens.md`. Keep the dark theme on first paint, use Manrope for headings and Inter for UI, and check contrast plus narrow/zoomed layouts.
- Use `lucide-react` as the default icon library. Size icons at 16–20px with a 2px stroke, use semantic color tokens, hide decorative icons from screen readers, and label icon-only controls. Compose icons with existing shared buttons rather than creating parallel icon-button primitives.
- Keep UI copy, Storybook examples, and source comments in English unless an issue explicitly requests localization.
- Before building UI, search `src/components/ui/` and existing feature components for a matching component or pattern. Import and compose shared components and their established variants instead of adding lookalikes or hard-coded colors.
- Each shared React primitive lives in `src/components/ui/<Component>/index.tsx`, with its stylesheet, `*.stories.tsx`, and tests in the same directory when needed. Preserve named exports and import via `@/components/ui/<Component>`; do not create a flat duplicate or a catch-all barrel.
- Keep feature-specific UI and its stories/tests with the feature (for example, `src/app/(auth)/app/admin/`). Extend a shared primitive only when reuse is clear; keep variants typed and update stories whenever public behavior or states change. Preserve App Router reserved names such as `page.tsx`, `layout.tsx`, and `route.ts`.
- Keep operational CLI entry points named by action under `scripts/auth/`, `scripts/vercel/`, or `scripts/migrations/`, with tests beside each script. Prisma SQL and database role/target guards stay in `prisma/scripts/`; update package, CI, and runbook paths when moving a script.
- Review labels, keyboard focus, disabled/error/loading states, dark contrast, and mobile layouts. Run `pnpm build-storybook` alongside the standard checks for shared UI changes; keep Storybook and story mocks out of production imports.

## Definition of done

- Meet all applicable Linear acceptance criteria, including error and unauthorized cases.
- Run `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` if build dependencies/env are available.
- Report actual command results, code changes, migrations, test coverage, and unverified integration assumptions. Never claim a check ran if it did not.
- Prepare a PR handoff referencing the Linear issue; the user handles GitHub PR creation and remote Git operations. Don't silently expand scope.

## Project skills

- Use `.agents/skills/implement-linear-issue/SKILL.md` when implementing a RUN-* ticket.
- Use `.agents/skills/architecture-review/SKILL.md` for an independent PR or diff review.
- Use `.agents/skills/db-migration/SKILL.md` when changing Prisma schema or migrations.

## Git Operations

- NEVER run `git push`, `git push --force`, or any command
  that uploads local changes to a remote repository.
- NEVER create or merge GitHub Pull Requests.
- Do not commit changes unless explicitly requested.
- You may edit files and run lint, typecheck, tests, and builds.
- After completing a task, report changed files and test results.
- All remote Git operations are performed manually by the user.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
