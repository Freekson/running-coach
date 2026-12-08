import { expect, it } from 'vitest'
import type { GoalInput } from './goals'
import { generateGoalName, uniqueGoalName } from './goal-name'

const goal: GoalInput = {
  name: '',
  type: 'PERFORMANCE',
  distanceMeters: 5000,
  targetTimeSeconds: 1500,
  targetCount: null,
  measurementWindow: null,
  durationWeeks: null,
  surface: 'ANY',
  elevationGainM: null,
}

it.each<[Partial<GoalInput>, string]>([
  [{}, '5 km under 25 min'],
  [{ targetTimeSeconds: null }, 'Run 5 km'],
  [{ targetTimeSeconds: 1 }, '5 km under 1 sec'],
  [{ targetTimeSeconds: 3661 }, '5 km under 1 h 1 min 1 sec'],
  [{ targetTimeSeconds: 3600 }, '5 km under 1 h'],
  [{ distanceMeters: 400, targetTimeSeconds: 75 }, '400 m under 1 min 15 sec'],
  [{ distanceMeters: 17345, targetTimeSeconds: null }, 'Run 17.345 km'],
  [{ distanceMeters: 1000.001, targetTimeSeconds: null }, 'Run 1.000001 km'],
  [{ distanceMeters: 0.001, targetTimeSeconds: null }, 'Run 0.001 m'],
  [{ type: 'COMPLETION', distanceMeters: 21097.5 }, 'Complete a half marathon'],
  [{ type: 'COMPLETION', distanceMeters: 42195 }, 'Complete a marathon'],
  [{ type: 'COMPLETION', distanceMeters: 17300 }, 'Complete a 17.3 km run'],
  [{ type: 'VOLUME', distanceMeters: 100000, measurementWindow: 'MONTH' }, 'Run 100 km per month'],
  [{ type: 'VOLUME', measurementWindow: 'WEEK' }, 'Run 5 km per week'],
  [{ type: 'VOLUME', measurementWindow: 'YEAR' }, 'Run 5 km per year'],
  [{ type: 'CONSISTENCY', targetCount: 4, measurementWindow: 'WEEK' }, 'Run 4 times per week'],
  [{ type: 'CONSISTENCY', targetCount: 1, measurementWindow: 'MONTH' }, 'Run 1 time per month'],
  [{ type: 'CONSISTENCY', targetCount: 200, measurementWindow: 'YEAR' }, 'Run 200 times per year'],
  [{ distanceMeters: null }, 'Improve running performance'],
  [{ type: 'COMPLETION', distanceMeters: null }, 'Complete a run'],
  [{ type: 'VOLUME', distanceMeters: null }, 'Build running volume'],
  [{ type: 'VOLUME', measurementWindow: null }, 'Run 5 km'],
  [{ type: 'CONSISTENCY' }, 'Run regularly'],
  [{ type: 'CONSISTENCY', measurementWindow: 'WEEK' }, 'Run regularly each week'],
])('generates a meaningful name for %o', (patch, expected) => {
  expect(generateGoalName({ ...goal, ...patch })).toBe(expected)
})

it('localizes decimal and grouped numbers without changing metric units', () => {
  expect(generateGoalName({ ...goal, distanceMeters: 17300 }, 'de-DE')).toBe('17,3 km under 25 min')
  expect(generateGoalName({ ...goal, type: 'VOLUME', distanceMeters: 1234500 }, 'en-US')).toBe(
    'Run 1,234.5 km',
  )
  expect(generateGoalName(goal, 'invalid_locale')).toBe('5 km under 25 min')
})

it('keeps generated names within the stored name limit at maximum parameter sizes', () => {
  for (const type of ['PERFORMANCE', 'COMPLETION', 'VOLUME', 'CONSISTENCY'] as const) {
    const name = generateGoalName({
      ...goal,
      type,
      distanceMeters: 999_999_999,
      targetTimeSeconds: 3_599_999,
      targetCount: 366,
      measurementWindow: 'YEAR',
    })
    expect(name.length).toBeLessThanOrEqual(150)
  }
})

it('uses the first free suffix and ignores unrelated names', () => {
  expect(uniqueGoalName('Run 5 km', ['Other name', 'Run 5 km (2)'])).toBe('Run 5 km')
  expect(uniqueGoalName('Run 5 km', ['Run 5 km', 'Run 5 km (3)'])).toBe('Run 5 km (2)')
  expect(uniqueGoalName('Run 5 km', ['Run 5 km', 'Run 5 km (2)', 'Run 5 km (3)'])).toBe(
    'Run 5 km (4)',
  )
})
