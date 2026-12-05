import type { TrainingWarning } from '@/lib/plan-import'

const checks = {
  frequency_jump: [
    'frequency',
    'More running days',
    'The proposed running frequency is higher than your recent recorded training. Check that the added days suit you.',
  ],
  duration_jump: [
    'volume',
    'A larger weekly workload',
    'Some weeks contain substantially more training than your recent recorded average. Consider reducing the starting load.',
  ],
  distance_jump: [
    'volume',
    'A larger weekly workload',
    'Some weeks contain substantially more training than your recent recorded average. Consider reducing the starting load.',
  ],
  long_distance: [
    'long_session',
    'Longer individual sessions',
    'Some sessions are substantially longer than recent recorded runs. Check those workouts before saving.',
  ],
  long_duration: [
    'long_session',
    'Longer individual sessions',
    'Some sessions are substantially longer than recent recorded runs. Check those workouts before saving.',
  ],
  dense_intervals: [
    'recovery',
    'Check recovery between sessions',
    'Repeated-effort sessions are frequent or close together. Check their effort and allow recovery.',
  ],
  interval_spacing: [
    'recovery',
    'Check recovery between sessions',
    'Repeated-effort sessions are frequent or close together. Check their effort and allow recovery.',
  ],
} satisfies Record<string, readonly [string, string, string]>

const informationalChecks = new Set([
  'limited_history',
  'recorded_break',
  'limited_intensity_evidence',
  'interval_evidence_limited',
  'pace_comparability',
  'duration_unknown',
])

export function summarizeTrainingChecks(warnings: TrainingWarning[]) {
  const concerns = new Map<
    string,
    { title: string; message: string; warnings: TrainingWarning[] }
  >()
  const information: TrainingWarning[] = []
  for (const warning of warnings) {
    if (informationalChecks.has(warning.code)) {
      information.push(warning)
      continue
    }
    const copy = Object.hasOwn(checks, warning.code)
      ? checks[warning.code as keyof typeof checks]
      : undefined
    // Unrecognized future checks remain visible rather than silently disappearing.
    const [key, title, message] = copy ?? [
      warning.code,
      'Check this part of the plan',
      warning.message,
    ]
    const group = concerns.get(key)
    if (group) group.warnings.push(warning)
    else concerns.set(key, { title, message, warnings: [warning] })
  }
  return { concerns: [...concerns.values()], information }
}
