// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { TrainingPlanActions } from './training-plan-actions'

it('keeps create primary and refresh secondary with their existing destinations', () => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<TrainingPlanActions />)
  const links = host.querySelectorAll('a')
  expect(links).toHaveLength(2)
  expect(links[0].textContent).toBe('Create training plan')
  expect(links[0].getAttribute('href')).toBe('/app/training/plan/new')
  expect(links[0].classList.contains('button--secondary')).toBe(false)
  expect(links[1].textContent).toBe('Refresh approved plan')
  expect(links[1].getAttribute('href')).toBe('/app/training/plan/refresh')
  expect(links[1].classList.contains('button--secondary')).toBe(true)
})
