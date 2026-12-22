import type { TrainingWarning } from '@/lib/plan-import'

// Ignore legacy heuristic warnings from older previews without acknowledging them.
const retiredChecks = new Set([
  'frequency_jump',
  'duration_jump',
  'distance_jump',
  'long_distance',
  'long_duration',
  'dense_intervals',
  'interval_spacing',
  'limited_history',
  'recorded_break',
  'limited_intensity_evidence',
  'interval_evidence_limited',
  'pace_comparability',
])

export function summarizeTrainingChecks(warnings: TrainingWarning[]) {
  const concerns = new Map<
    string,
    { title: string; message: string; warnings: TrainingWarning[] }
  >()
  for (const warning of warnings) {
    if (retiredChecks.has(warning.code)) continue
    const [key, title, message] =
      warning.code === 'duration_unknown'
        ? [
            warning.code,
            'Check session duration',
            'Some workouts cannot be checked against your selected session time limit. Review their duration before saving.',
          ]
        : [warning.code, 'Check this part of the plan', warning.message]
    const group = concerns.get(key)
    if (group) group.warnings.push(warning)
    else concerns.set(key, { title, message, warnings: [warning] })
  }
  return { concerns: [...concerns.values()] }
}
