/** Format an absolute instant. Browser fallback is only safe after hydration. */
export function formatLocalDateTime(
  value: string,
  timezone?: string,
  locale = 'en-US',
): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

export function formatLocalTime(value: string, timezone?: string): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

export function formatLocalDay(value: string, timezone?: string): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    month: 'short',
    day: 'numeric',
  }).format(date)
}

/** Offset for a new date-only weight reading, using local noon away from DST gaps. */
export function localNoonOffsetMinutes(date: string, timezone: string): number {
  const noon = Date.parse(`${date}T12:00:00Z`)
  let instant = noon
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(instant))
    const part = (type: string) => parts.find((p) => p.type === type)!.value
    const wall = Date.parse(
      `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:00Z`,
    )
    instant += noon - wall
  }
  return (instant - noon) / 60_000
}
