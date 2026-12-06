import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
vi.mock('./fonts', () => ({
  bodyFont: { variable: 'body-font' },
  headingFont: { variable: 'heading-font' },
}))
import RootLayout from './layout'

it('keeps fonts and notifications without the retired public landing navigation or footer', () => {
  const html = renderToStaticMarkup(
    <RootLayout>
      <main>Authenticated application</main>
    </RootLayout>,
  )
  expect(html).toContain('Authenticated application')
  expect(html).toContain('body-font')
  expect(html).not.toContain('Main navigation')
  expect(html).not.toContain('coming soon')
  expect(html).not.toContain('site-header')
  expect(html).not.toContain('site-footer')
})
