import { NextResponse, type NextRequest } from 'next/server'
import { APP_PATH_HEADER, legacyAppPath } from '@/lib/app-destination'

export function proxy(request: NextRequest) {
  const canonical = legacyAppPath(request.nextUrl.pathname)
  if (canonical) {
    const destination = request.nextUrl.clone()
    destination.pathname = canonical
    return NextResponse.redirect(destination, 308)
  }
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set(APP_PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search)
  return NextResponse.next({ request: { headers: requestHeaders } })
}

export const config = {
  matcher: [
    '/',
    '/app/:path*',
    '/dashboard',
    '/workouts/:path*',
    '/training/:path*',
    '/plans/:path*',
    '/calendar/:path*',
    '/goals/:path*',
    '/health/:path*',
    '/settings/:path*',
    '/admin/:path*',
  ],
}
