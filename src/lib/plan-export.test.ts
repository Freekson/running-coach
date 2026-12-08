import { expect, it } from 'vitest'
import { defaultExportConsent, exportConsentSchema, exportSelectionSchema } from './plan-export'

it('defaults fresh exports to core running data while keeping sensitive health opt-in', () => {
  expect(defaultExportConsent).toEqual({
    recordedActivityMetrics: true,
    activityHeartRate: true,
    recordedLaps: true,
    athleteReport: true,
    limitationsOrFatigue: false,
    recovery: false,
    assessmentFeedback: false,
  })
})

it('requires explicit category choices at the server boundary instead of silently opting in', () => {
  expect(exportConsentSchema.safeParse({}).success).toBe(false)
  expect(exportSelectionSchema.safeParse({}).success).toBe(false)
})
