# Canonical application routes (RUN-93)

Dashboard is the authenticated `/` page. `(auth)/(app)` is a route group with a
shared session check, not a URL prefix. Pages and server actions retain their
own verified-session, owner and ADMIN checks. Public sign-in and invite-only
sign-up remain outside the protected group. Auth handlers, trusted origins,
cookie configuration and private diagnostic APIs are unchanged.

| Legacy bookmark                      | Canonical destination                   |
| ------------------------------------ | --------------------------------------- |
| `/app`, `/app/dashboard`             | `/`                                     |
| `/app/training` and activity details | `/training` and the same nested details |
| `/app/plans`                         | `/plans`                                |
| `/app/training/plan/*`               | `/training/plan/*`                      |
| `/app/goals/*`                       | `/goals/*`                              |
| `/app/calendar`                      | `/calendar`                             |
| `/app/health`                        | `/health`                               |
| `/app/settings`                      | `/settings`                             |
| `/app/admin`                         | `/admin`                                |
| `/app/workouts`, `/workouts`         | `/plans`                                |

The proxy redirects supported legacy bookmarks with 308 and preserves the query
string, including revision, goal, draft and activity-history context. It never
maps an invented `/app/api/*` alias into `/api/*`. Canonical requests have their
real path and query placed in the internal destination header; client-supplied
values are overwritten. Sign-in accepts only known local application routes.
External URLs, malformed paths, encoded path separators, fragments and nested
auth redirects fall back to Dashboard. Legacy history return links normalize to
`/training` without dropping valid filters.

Goals do not offer plan creation. Legacy goal-export bookmarks authenticate and
validate the goal before redirecting to the existing shared wizard, retaining
owned refresh-draft context where present. Deleted drafts show a recoverable
unavailable state. Browser draft keys and stored artifacts keep their existing
owner/version namespace; there is no local-storage or database migration.
Completed/canceled plans and exact immutable revision selection keep their
existing authorization and read-only behavior.

The public landing navigation, placeholder content and Status page are removed.
`/status` now returns 404. Release tooling uses the minimal
[`/api/health` contract](health-check.md), while DB readiness and operational
diagnostics remain private. Deploy the updated app and smoke script together.
Keep canonical-route compatibility in any application rollback because legacy
308 redirects can be cached by browsers.

## Verification

`pnpm test` covers proxy matching, query-preserving redirects, safe destinations,
page-level access, sign-in/up callbacks, navigation and draft restoration.
`pnpm test:db` covers actual auth, invitations and cross-user domain/API privacy.

With a marked development/test database and `pnpm dev` running at the configured
Better Auth local origin, run `pnpm test:routes`. It creates isolated synthetic
invitees, verifies real HTTP sessions, canonical/legacy routes, role and owner
boundaries, terminal history and deleted drafts, then deletes its fixtures.
`ROOT_ROUTES_ORIGIN` defaults to `http://localhost:3000`; this suite refuses
non-local origins and Vercel environments. CI runs it against the disposable
PostgreSQL service after migrations and the database suite. Some Next.js
streamed not-found responses carry HTTP 200; tests verify the private page
content is absent and retain explicit 401/403 assertions for JSON APIs.

Preview/Production release smoke checks additionally verify anonymous root
access, legacy revision redirects, retired Status, exact health JSON without
cookies, invite rejection, session/admin API protection and protected DB identity.
Live deployment verification remains an operator step.
