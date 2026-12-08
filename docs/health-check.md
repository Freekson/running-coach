# Public liveness contract (RUN-93)

`GET /api/health` is an unauthenticated liveness check. It returns HTTP 200,
`Content-Type: application/json`, `Cache-Control: no-store`, and exactly
`{"status":"ok"}`. It sets no cookies and accepts no credentials or parameters.
Next.js also supplies HEAD and OPTIONS; unsupported mutation methods return 405.

This endpoint proves the application runtime can answer a request. It does not
query the database, authenticate a session, decrypt credentials or contact a
provider. Its response contains no environment, deployment identity, database
marker, user information or operational aggregates. Database readiness remains
the separate protected `/api/internal/db-verify` check, and diagnostics remain
ADMIN-only at `/api/admin/operations`.

The `/status` page is retired and returns 404. Preview and Production release
smoke checks use `/api/health` and verify the exact response, cache policy and
absence of cookies before checking the existing private auth and DB boundaries.
