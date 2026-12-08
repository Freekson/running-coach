// A date-only value has no instant to convert. UTC preserves its calendar day
// while the locale determines the displayed order, month names and punctuation.
export function formatLocalDate(
  date: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' },
) {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  )
}
