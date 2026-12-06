/** Public liveness only; database readiness and diagnostics stay private. */
export function GET() {
  return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } })
}
