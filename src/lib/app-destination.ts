const appPath = /^\/(?:training|plans|calendar|goals|health|settings|admin)(?:\/[a-zA-Z0-9-]+)*\/?$/

export const APP_PATH_HEADER = 'x-running-coach-app-path'

/** Legacy aliases are limited to app pages, so /app/api can never alias /api. */
export function legacyAppPath(pathname: string): string | null {
  if (['/app', '/app/', '/app/dashboard', '/app/dashboard/', '/dashboard'].includes(pathname))
    return '/'
  if (/^\/(?:app\/)?workouts(?:\/.*)?$/.test(pathname)) return '/plans'
  if (pathname.startsWith('/app/') && appPath.test(pathname.slice(4))) return pathname.slice(4)
  return null
}

// Queries preserve revision/draft and history state. Only known local app paths
// can be destinations; URL schemes, fragments and encoded path separators fail closed.
export function safeAppDestination(value: string | null): string {
  if (!value || value.length > 4096 || /[\\#\u0000-\u001f\u007f]/.test(value)) return '/'
  const queryStart = value.indexOf('?')
  const pathname = queryStart === -1 ? value : value.slice(0, queryStart)
  const canonical = legacyAppPath(pathname) ?? pathname
  if (canonical !== '/' && !appPath.test(canonical)) return '/'
  const query = new URLSearchParams(queryStart === -1 ? '' : value.slice(queryStart + 1))
  if (['next', 'callbackURL', 'redirectTo'].some((key) => query.has(key))) return '/'
  return canonical + (queryStart === -1 ? '' : value.slice(queryStart))
}
