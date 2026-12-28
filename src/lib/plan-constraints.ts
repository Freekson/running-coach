import { z } from 'zod'
import { localDateSchema } from './goals'

export const availableWeekdaysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1)
  .max(7)
  .refine((days) => new Set(days).size === days.length, 'Choose each weekday once')
export const timezoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value })
      return true
    } catch {
      return false
    }
  }, 'Choose a valid timezone')

export const planConstraintsSchema = z
  .strictObject({
    sessionsPerWeek: z.number().int().min(1).max(7),
    availableWeekdays: availableWeekdaysSchema,
    maxSessionMinutes: z.number().int().min(5).max(1440).nullable(),
    startDate: localDateSchema.nullable(),
    eventDate: localDateSchema.nullable().optional(),
    timezone: timezoneSchema,
  })
  .refine(
    (constraints) =>
      !constraints.eventDate ||
      !constraints.startDate ||
      constraints.eventDate >= constraints.startDate,
    {
      path: ['eventDate'],
      message: 'Event date must be on or after the Plan start date',
    },
  )

export type PlanConstraints = z.infer<typeof planConstraintsSchema>

export function resolveAthleteTimezone(preferred: unknown, browser: unknown): string {
  return timezoneSchema.safeParse(preferred).data ?? timezoneSchema.safeParse(browser).data ?? 'UTC'
}

export function browserTimezoneFromCookie(value: string | undefined): string | undefined {
  try {
    return timezoneSchema.safeParse(decodeURIComponent(value ?? '')).data
  } catch {
    return undefined
  }
}

export function planConstraintDefaults(
  profile: {
    defaultTrainingDaysPerWeek: number | null
    defaultAvailableWeekdays: unknown
    preferredTimezone: string | null
  } | null,
  browserTimezone?: string,
): PlanConstraints {
  const days = availableWeekdaysSchema.safeParse(profile?.defaultAvailableWeekdays)
  const sessions = z.number().int().min(1).max(7).safeParse(profile?.defaultTrainingDaysPerWeek)
  const availableWeekdays = days.success ? [...days.data] : [0, 1, 2, 3, 4, 5, 6]
  // Retain the legacy database field for existing drafts, but do not use it as
  // a scheduling constraint. The coach chooses the actual weekly frequency.
  const sessionsPerWeek = Math.min(sessions.success ? sessions.data : 3, availableWeekdays.length)
  return planConstraintsSchema.parse({
    sessionsPerWeek,
    availableWeekdays,
    maxSessionMinutes: null,
    startDate: null,
    timezone: resolveAthleteTimezone(profile?.preferredTimezone, browserTimezone),
  })
}
