import type { GoalInput } from './goals'

type NamingFields = Pick<
  GoalInput,
  'type' | 'distanceMeters' | 'targetTimeSeconds' | 'targetCount' | 'measurementWindow'
>

/** Copy stays in English like the app; numbers follow the athlete's browser locale. */
export function generateGoalName(goal: NamingFields, locale = 'en-US'): string {
  let numbers: Intl.NumberFormat
  try {
    numbers = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
  } catch {
    numbers = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 })
  }
  const number = (value: number) => numbers.format(value)
  const distance =
    goal.distanceMeters === null
      ? null
      : goal.distanceMeters < 1000
        ? `${number(goal.distanceMeters)} m`
        : `${number(goal.distanceMeters / 1000)} km`
  const window = goal.measurementWindow?.toLowerCase()

  switch (goal.type) {
    case 'PERFORMANCE': {
      if (distance === null) return 'Improve running performance'
      if (goal.targetTimeSeconds === null) return `Run ${distance}`
      const seconds = goal.targetTimeSeconds
      const duration = [
        seconds >= 3600 ? `${number(Math.floor(seconds / 3600))} h` : '',
        Math.floor((seconds % 3600) / 60) ? `${number(Math.floor((seconds % 3600) / 60))} min` : '',
        seconds % 60 ? `${number(seconds % 60)} sec` : '',
      ]
        .filter(Boolean)
        .join(' ')
      return `${distance} under ${duration}`
    }
    case 'COMPLETION':
      if (goal.distanceMeters === 21097.5) return 'Complete a half marathon'
      if (goal.distanceMeters === 42195) return 'Complete a marathon'
      return distance === null ? 'Complete a run' : `Complete a ${distance} run`
    case 'VOLUME':
      return distance === null
        ? 'Build running volume'
        : `Run ${distance}${window ? ` per ${window}` : ''}`
    case 'CONSISTENCY':
      return goal.targetCount === null
        ? `Run regularly${window ? ` each ${window}` : ''}`
        : `Run ${number(goal.targetCount)} ${goal.targetCount === 1 ? 'time' : 'times'}${window ? ` per ${window}` : ''}`
  }
}

export function uniqueGoalName(base: string, existingNames: Iterable<string>): string {
  const names = new Set(existingNames)
  let name = base
  for (let suffix = 2; names.has(name); suffix++) name = `${base} (${suffix})`
  return name
}
